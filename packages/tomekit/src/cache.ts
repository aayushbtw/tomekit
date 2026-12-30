import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { BodyStore } from "./body-store";
import { isFile, isFileRead } from "./collection";
import type {
  BuiltDocument,
  CachedEntry,
  EntryCache,
  FileRead,
  SkippedDocument,
} from "./collection";
import { documentContents, documentMetadata } from "./document";
import { replaceFile, replaceFileSync } from "./generate";
import { imagePathOf, isImage, withImagePath } from "./image";
import { isBoolean, isNumber, isObject, isPrimitive, isString } from "./kind";
import { NO_BODY } from "./serialize";
import type { DateAt } from "./serialize";
import {
  assertContentValue,
  isFields,
  isList,
  isMap,
  isPlainObject,
  isSet,
} from "./value";
import type { ContentFields, ContentValue } from "./value";

/** Checked from the root up. `runnerImport` lists no file under `node_modules`, so a package upgrade shows only here. */
const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];

/** A cache file is written in pieces of about this length, so no one string holds all of it. */
const PIECE_LENGTH = 256 * 1024;

/** How `Number` spells the numbers JSON can't hold. */
const SPECIAL_NUMBERS = new Set(["-0", "-Infinity", "Infinity", "NaN"]);

/** A `ContentValue` as JSON. See `encode` for the tagged lists. */
type Encoded = boolean | number | string | null | EncodedFields | EncodedList;

interface EncodedFields {
  readonly [key: string]: Encoded;
}

/** A tag, then the items it needs. */
type EncodedList = readonly Encoded[];

/** One document in a cache file. */
interface CacheRecord {
  /** Where the body is in the file's `bodies`. */
  body?: readonly [hash: string, offset: number, length: number];
  dates?: readonly DateAt[];
  file?: string;
  moduleImages?: string[];
  moduleText?: string;
  hash: string;
  json?: string;
  module?: string;
  reads?: readonly FileRead[];
  setsSlug: boolean;
  /** The reason the transform skipped the document, or `null` when it gave none. */
  skip?: string | null;
  slug: string;
  value?: Encoded;
}

interface CacheFile {
  /** The file that holds the bodies, relative to this one. */
  bodies?: string;
  collection: string;
  entries: CacheRecord[];
  key: string;
}

function isImageItems([file, fields, ...rest]: EncodedList): boolean {
  return (
    rest.length === 0 &&
    isString(file) &&
    fields !== undefined &&
    isFields(fields)
  );
}

/** Whether a list of checked items has a known tag and the items that tag needs. */
function isTagged(list: EncodedList): boolean {
  const [tag, ...items] = list;
  const [first, second] = items;

  if (!isString(tag)) {
    return false;
  }

  switch (tag) {
    case "a":
    case "s": {
      return true;
    }

    case "d": {
      return items.length === 1 && (first === null || isNumber(first));
    }

    case "h":
    case "u": {
      return items.length === 0;
    }

    case "i": {
      return isImageItems(items);
    }

    case "l": {
      return items.length === 1 && isString(first) && URL.canParse(first);
    }

    case "m": {
      return items.length % 2 === 0;
    }

    case "n": {
      return (
        items.length === 1 && isString(first) && SPECIAL_NUMBERS.has(first)
      );
    }

    case "r": {
      return items.length === 2 && isString(first) && isString(second);
    }

    default: {
      return false;
    }
  }
}

function isEncoded(value: unknown): value is Encoded {
  if (value === null) {
    return true;
  }

  if (isPrimitive(value)) {
    return isBoolean(value) || isNumber(value) || isString(value);
  }

  if (Array.isArray(value)) {
    return value.every(isEncoded) && isTagged(value);
  }

  return isPlainObject(value) && Object.values(value).every(isEncoded);
}

function isDateAt(value: unknown): value is DateAt {
  return (
    isPlainObject(value) &&
    "at" in value &&
    isString(value.at) &&
    "time" in value &&
    (value.time === null || isNumber(value.time))
  );
}

function hasStoredBody(
  value: unknown
): value is Required<Pick<CacheRecord, "body" | "json">> {
  return (
    isPlainObject(value) &&
    "json" in value &&
    isString(value.json) &&
    value.json.startsWith(NO_BODY) &&
    "body" in value &&
    Array.isArray(value.body) &&
    value.body.length === 3 &&
    isString(value.body[0]) &&
    isNumber(value.body[1]) &&
    isNumber(value.body[2])
  );
}

function hasOptionalFields(
  value: unknown
): value is Pick<
  CacheRecord,
  "body" | "dates" | "file" | "module" | "moduleImages" | "moduleText" | "reads"
> {
  return (
    isPlainObject(value) &&
    !(
      ("body" in value && !hasStoredBody(value)) ||
      ("dates" in value &&
        !(
          "json" in value &&
          Array.isArray(value.dates) &&
          value.dates.every(isDateAt)
        )) ||
      ("file" in value && !isString(value.file)) ||
      ("module" in value && !isString(value.module)) ||
      ("moduleImages" in value &&
        !(
          Array.isArray(value.moduleImages) &&
          value.moduleImages.every(isString)
        )) ||
      ("moduleText" in value &&
        !("module" in value && isString(value.moduleText))) ||
      ("reads" in value &&
        !(Array.isArray(value.reads) && value.reads.every(isFileRead)))
    )
  );
}

function isCacheRecord(value: unknown): value is CacheRecord {
  if (
    !isPlainObject(value) ||
    !("hash" in value && isString(value.hash)) ||
    !("slug" in value && isString(value.slug)) ||
    !("setsSlug" in value && isBoolean(value.setsSlug)) ||
    !hasOptionalFields(value)
  ) {
    return false;
  }

  const outputs = [
    "json" in value && isString(value.json),
    "value" in value && isEncoded(value.value),
    "skip" in value && (value.skip === null || isString(value.skip)),
  ];

  return outputs.filter(Boolean).length === 1;
}

function isCacheFile(value: unknown): value is CacheFile {
  return (
    isPlainObject(value) &&
    (!("bodies" in value) || isString(value.bodies)) &&
    "collection" in value &&
    isString(value.collection) &&
    "key" in value &&
    isString(value.key) &&
    "entries" in value &&
    Array.isArray(value.entries) &&
    value.entries.every(isCacheRecord)
  );
}

/**
 * A value as JSON, keeping what JSON would drop or change. Arrays and values
 * JSON can't hold become a list that starts with a tag: `a` array (`h` for a
 * hole), `d` Date, `i` image from `image()` with its path and fields, `l` URL,
 * `m` Map of `[key, value]` pairs, `n` NaN, ±Infinity or -0, `r` RegExp, `s`
 * Set, `u` undefined.
 */
function encode(value: ContentValue): Encoded {
  if (value === undefined) {
    return ["u"];
  }

  if (value === null) {
    return null;
  }

  if (isNumber(value)) {
    if (Object.is(value, -0)) {
      return ["n", "-0"];
    }

    return Number.isFinite(value) ? value : ["n", String(value)];
  }

  if (isList(value)) {
    return [
      "a",
      ...Array.from({ length: value.length }, (_, index) =>
        index in value ? encode(value[index]) : ["h"]
      ),
    ];
  }

  if (isFields(value)) {
    // `fromEntries` defines each key, so a `__proto__` key stays a key.
    const fields = Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, encode(entry)])
    );

    return isImage(value) ? ["i", imagePathOf(value), fields] : fields;
  }

  if (isMap(value)) {
    return [
      "m",
      ...[...value].flatMap(([key, entry]) => [encode(key), encode(entry)]),
    ];
  }

  if (isSet(value)) {
    return ["s", ...[...value].map((entry) => encode(entry))];
  }

  if (value instanceof Date) {
    const time = value.getTime();

    return ["d", Number.isNaN(time) ? null : time];
  }

  if (value instanceof URL) {
    return ["l", value.href];
  }

  if (value instanceof RegExp) {
    return ["r", value.source, value.flags];
  }

  return value;
}

// `isTagged` checked every list, so the fallback is never used.
function textOf(value: Encoded | undefined): string {
  return isString(value) ? value : "";
}

function isHole(value: Encoded): boolean {
  return isList(value) && value[0] === "h";
}

function decodeFields(fields: EncodedFields): ContentFields {
  return Object.fromEntries(
    Object.entries(fields).map(([key, entry]) => [key, decode(entry)])
  );
}

function decode(value: Encoded): ContentValue {
  if (!isList(value)) {
    return isFields(value) ? decodeFields(value) : value;
  }

  const [head, ...items] = value;
  const [first = null, second = null] = items;

  switch (textOf(head)) {
    case "a": {
      const list: ContentValue[] = [];
      list.length = items.length;

      for (const [index, item] of items.entries()) {
        if (!isHole(item)) {
          list[index] = decode(item);
        }
      }

      return list;
    }

    case "d": {
      return new Date(isNumber(first) ? first : Number.NaN);
    }

    case "i": {
      return withImagePath(
        isFields(second) ? decodeFields(second) : {},
        textOf(first)
      );
    }

    case "l": {
      return new URL(textOf(first));
    }

    case "m": {
      const map = new Map<ContentValue, ContentValue>();

      for (let index = 0; index < items.length; index += 2) {
        map.set(decode(items[index] ?? null), decode(items[index + 1] ?? null));
      }

      return map;
    }

    case "n": {
      return Number(textOf(first));
    }

    case "r": {
      return new RegExp(textOf(first), textOf(second));
    }

    case "s": {
      return new Set(items.map((item) => decode(item)));
    }

    default: {
      return undefined;
    }
  }
}

function recordOf(
  document: BuiltDocument | SkippedDocument,
  hash: string
): CacheRecord {
  const { file, reads, setsSlug, slug } = document;

  const origin = {
    file,
    hash,
    reads: reads.length === 0 ? undefined : reads,
    setsSlug,
    slug,
  };

  if ("skipReason" in document) {
    return { ...origin, skip: document.skipReason ?? null };
  }

  const { module, moduleImages, moduleText } = document;

  const record = {
    ...origin,
    module,
    moduleImages: moduleImages.length === 0 ? undefined : [...moduleImages],
    moduleText,
  };

  if ("value" in document) {
    return { ...record, value: encode(document.value) };
  }

  const { body, dates, json } = document.serialized;

  return {
    ...record,
    body: body && [body.hash, body.offset, body.length],
    dates,
    json,
  };
}

function isDateKeys(
  value: unknown
): value is readonly [parents: readonly string[], key: string] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Array.isArray(value[0]) &&
    value[0].every(isString) &&
    isString(value[1])
  );
}

function childOf(parent: ContentValue, key: string): ContentValue {
  if (isList(parent)) {
    return parent[Number(key)];
  }

  return isFields(parent) && Object.hasOwn(parent, key)
    ? parent[key]
    : undefined;
}

/** Puts a Date back into a document, or returns `false` when the document has no such place. */
function restoreDate(document: ContentValue, { at, time }: DateAt): boolean {
  const keys: unknown = JSON.parse(`[${at}]`);

  // `at` is written into the generated module as it is, so it must be exactly these keys.
  if (!isDateKeys(keys) || JSON.stringify(keys) !== `[${at}]`) {
    return false;
  }

  const [parents, key] = keys;
  let parent = document;

  for (const name of parents) {
    parent = childOf(parent, name);
  }

  if (!isObject(parent) || !Object.hasOwn(parent, key)) {
    return false;
  }

  Object.assign(parent, { [key]: new Date(time ?? Number.NaN) });

  return true;
}

/** The document a record holds, or `undefined` when its Dates or its body are broken. */
function documentOf(
  record: CacheRecord,
  bodies: string,
  store: BodyStore | undefined
): BuiltDocument | SkippedDocument | undefined {
  const {
    body,
    dates,
    file,
    json,
    module,
    moduleImages = [],
    moduleText,
    reads = [],
    setsSlug,
    skip,
    slug,
    value,
  } = record;

  const origin = { file, locate: undefined, reads, setsSlug, slug };
  const modules = { module, moduleImages, moduleText };

  if (json !== undefined) {
    const document: unknown = JSON.parse(json);
    assertContentValue(document);

    for (const date of dates ?? []) {
      if (!restoreDate(document, date)) {
        return undefined;
      }
    }

    const serialized = dates === undefined ? { json } : { dates, json };
    const contents = { ...modules, metadata: documentMetadata(document) };

    if (body === undefined) {
      return { ...origin, ...contents, serialized };
    }

    const [hash, offset, length] = body;
    const stored = store?.adopt(bodies, { hash, length, offset });

    return (
      stored && {
        ...origin,
        ...contents,
        serialized: { ...serialized, body: stored },
      }
    );
  }

  if (value !== undefined) {
    return { ...origin, ...modules, ...documentContents(decode(value)) };
  }

  return { ...origin, skipReason: skip ?? undefined };
}

async function readIfPresent(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch {
    return undefined;
  }
}

function foldersUp(directory: string): string[] {
  const parent = path.dirname(directory);

  return parent === directory ? [directory] : [directory, ...foldersUp(parent)];
}

/** The lockfiles in the closest folder that has any, from `root` up. */
async function lockfilesOf(root: string): Promise<Buffer[]> {
  const levels = await Promise.all(
    foldersUp(root).map(
      async (directory) =>
        await Promise.all(
          LOCKFILES.map(
            async (name) => await readIfPresent(path.join(directory, name))
          )
        )
    )
  );

  return (
    levels
      .map((found) => found.filter((text) => text !== undefined))
      .find((lockfiles) => lockfiles.length > 0) ?? []
  );
}

/** tomekit's own code, so a new version or a local build clears the cache. */
async function ownCode(): Promise<Buffer[]> {
  const extension = path.extname(import.meta.filename);

  const entries = await readdir(import.meta.dirname);

  const names = entries
    .filter((name) => name.endsWith(extension) || name.endsWith(".wasm"))
    .toSorted();

  return await Promise.all(
    names.map(
      async (name) => await readFile(path.join(import.meta.dirname, name))
    )
  );
}

function hashOf(parts: readonly (Buffer | string)[]): string {
  const hash = createHash("sha1");

  for (const part of parts) {
    // Each part's length first, so moving bytes between parts changes the hash.
    hash.update(`\0${part.length}\0`).update(part);
  }

  return hash.digest("base64");
}

/**
 * The code a transform runs besides the config: installed packages and
 * tomekit itself. `undefined` without a lockfile, since a package upgrade
 * could then go unnoticed. Needs no config, so it can run while one imports.
 */
async function codeKey(root: string): Promise<string | undefined> {
  // Never rejects: a build whose config fails to import never awaits it.
  try {
    const [lockfiles, code] = await Promise.all([lockfilesOf(root), ownCode()]);

    return lockfiles.length === 0 ? undefined : hashOf([...lockfiles, ...code]);
  } catch {
    return undefined;
  }
}

/** What every cached result depends on besides its entry: `codeKey`, plus the config and the files it imports. */
async function cacheKey(
  code: string,
  root: string,
  configFiles: readonly string[]
): Promise<string> {
  const configs = await Promise.all(
    configFiles
      .toSorted()
      .map(async (file) => [
        path.relative(root, file),
        (await readIfPresent(file)) ?? "missing",
      ])
  );

  return hashOf([code, ...configs.flat()]);
}

/**
 * A collection's cached results, or an empty cache when the file is missing,
 * unreadable, or from another key. Drops documents whose module file is gone,
 * unless tomekit writes that file itself from the record.
 */
async function readCache(
  file: string,
  {
    collection,
    key,
    root,
    store,
  }: { collection: string; key: string; root: string; store?: BodyStore }
): Promise<EntryCache> {
  // Only a cache: anything wrong with it means building without it.
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf-8"));

    if (
      !isCacheFile(parsed) ||
      parsed.key !== key ||
      parsed.collection !== collection
    ) {
      return new Map();
    }

    const present = await Promise.all(
      parsed.entries.map(
        async (record) =>
          record.module === undefined ||
          record.moduleText !== undefined ||
          (await isFile(path.join(root, record.module)))
      )
    );

    const cache: EntryCache = new Map();
    const bodies = path.resolve(path.dirname(file), parsed.bodies ?? "");

    for (const [index, record] of parsed.entries.entries()) {
      if (present[index] !== true) {
        continue;
      }

      const document = documentOf(record, bodies, store);

      if (document === undefined) {
        return new Map();
      }

      cache.set(record.slug, { document, hash: record.hash });
    }

    return cache;
  } catch {
    return new Map();
  }
}

function* cacheText({
  bodies,
  collection,
  entries,
  key,
}: {
  bodies: string | undefined;
  collection: string;
  entries: readonly CachedEntry[];
  key: string;
}): Generator<string, void> {
  let piece = `{"collection":${JSON.stringify(collection)},"entries":[`;

  for (const [index, { document, hash }] of entries.entries()) {
    const record = JSON.stringify(recordOf(document, hash));
    piece += index === 0 ? record : `,${record}`;

    if (piece.length >= PIECE_LENGTH) {
      yield piece;
      piece = "";
    }
  }

  const last = JSON.stringify({ key, bodies }).slice(1);

  yield `${piece}],${last}`;
}

async function writeCache(
  file: string,
  {
    bodiesFile,
    cache,
    collection,
    key,
  }: {
    bodiesFile?: string | undefined;
    cache: EntryCache;
    collection: string;
    key: string;
  }
): Promise<void> {
  // Copied before the first `await`, since a rebuild can change the cache during the write.
  const entries = [...cache.values()];

  const bodies =
    bodiesFile === undefined
      ? undefined
      : path.relative(path.dirname(file), bodiesFile);

  const text = cacheText({ bodies, collection, entries, key });

  if (bodies === undefined) {
    await replaceFile(file, text);
  } else {
    // At once, since a later build can move the bodies.
    replaceFileSync(file, text);
  }
}

export {
  cacheKey,
  codeKey,
  foldersUp,
  hashOf,
  LOCKFILES,
  readCache,
  writeCache,
};
