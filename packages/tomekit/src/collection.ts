import { hash } from "node:crypto";
import type { Stats } from "node:fs";
import { open, stat } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { escapeGlob, hasStableEntries, isMissing, REBUILDS } from "./directory";
import type { Glob } from "./directory";
import { assertTransformResult, buildDocument } from "./document";
import {
  ContentError,
  MissingFileError,
  MissingImageError,
  MissingModuleError,
  UnsupportedImageError,
} from "./errors";
import type { ContentSubject } from "./errors";
import { imageOf, imageOfHead } from "./image";
import type { PathedImage } from "./image";
import type {
  CollectionConfig,
  Entry,
  FileInfo,
  LoadContext,
  LoadResult,
  Source,
  TransformContext,
} from "./index";
import { isNumber, isObject, isString } from "./kind";
import { isFileModule, moduleSourceOf } from "./module";
import { isLocated, LOCATE } from "./parse";
import type { Locate, Position } from "./parse";
import { PROFILE, timed } from "./profile";
import type { Profile } from "./profile";
import { serialize } from "./serialize";
import type { Serialized } from "./serialize";
import { REASON, Skipped } from "./skipped";
import { validate } from "./validate";
import type { ValidateResult } from "./validate";
import { assertContentValue, isPlainObject, keysOfString } from "./value";
import type { ContentValue } from "./value";

type FileStat =
  | readonly [relative: string]
  | readonly [relative: string, size: number, mtimeMs: number, ctimeMs: number];

/** A document as the build needs it: its output, serialized for the generated module, and where it came from. */
interface BuiltDocument {
  /** `output`, ready to write into the generated module. Empty for a skipped document. */
  serialized: Serialized;
  /** Relative to the root, or `undefined` when the loader gave no file. */
  file: string | undefined;
  /** The images a generated module imports, relative to the root. */
  moduleImages: readonly string[];
  moduleText: string | undefined;
  /** Where a metadata key is written, when the loader can tell. */
  locate: Locate | undefined;
  /** The file the body points at, relative to the root, when the body is a module. */
  module: string | undefined;
  output: ContentValue | Skipped;
  reads: FileStat[];
  /** Computed before the transform, so lookups work whatever it returns. */
  slug: string;
  /** Whether the metadata sets `slug`, rather than the loader choosing it. */
  setsSlug: boolean;
}

/** An entry's last result by slug, reused while the entry and the config are unchanged. */
type EntryCache = Map<string, { document: BuiltDocument; hash: string }>;

/** One `watch` call's globs, as absolute patterns. */
interface WatchGroup {
  /** Only leaves out files matched by `include` from the same call. */
  exclude: string[];
  include: string[];
}

interface CollectionResult {
  /** Slugs of entries with errors, so a reference to one can say why it does not resolve. */
  broken: Set<string>;
  /** Whether this load added to or removed from the cache, so it needs saving. */
  cacheChanged: boolean;
  /** Every kept document, in the loader's order. Broken entries are left out. */
  documents: BuiltDocument[];
  errors: ContentError[];
  /** Whether `load` threw or returned no `entries` array. */
  failed: boolean;
  readFiles: ReadonlySet<string>;
  /** Slugs a transform skipped, with the reason it gave. */
  skipped: Map<string, string | undefined>;
  /** Every `watch` call `load` made, including before it threw. */
  watched: WatchGroup[];
  warnings: string[];
}

type EntryResult =
  | { document: BuiltDocument; errors?: undefined }
  | { errors: ContentError[] };

const stableEntryHashes = new WeakMap<Entry, string>();

function skip(reason?: string): Skipped {
  return new Skipped(reason);
}

/** Changes whenever anything the transform or the document could depend on changes. */
function entryHashOf(
  entry: Entry,
  file: ContentValue,
  metadata: ContentValue
): string {
  const serialized = serialize({ file, metadata, slug: entry.slug });

  const rest = "json" in serialized ? serialized.json : serialized.source;
  // The body goes in as it is, since escaping it into the JSON costs more than hashing it.
  const body = entry.body === undefined ? "-" : `+${entry.body}`;

  return hash("sha1", `${rest.length}:${rest}${body}`, "base64");
}

/** Returns `entryHash`, kept for the entry when its loader's entries are stable. */
function remembered(entry: Entry, entryHash: string, stable: boolean): string {
  if (stable) {
    stableEntryHashes.set(entry, entryHash);
  }

  return entryHash;
}

function metadataOf(entry: Entry): ContentValue {
  const raw: unknown = entry.metadata ?? {};
  assertContentValue(raw);

  return raw;
}

function fileOf(entry: Entry): ContentValue {
  const file: unknown = entry.file;
  assertContentValue(file, ["file"]);

  return file;
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isSlug(value: unknown): value is string {
  return isString(value) && value !== "";
}

function reportedSlugs(issues: LoadResult["issues"] = []): string[] {
  return issues.flatMap(({ slug }) => (isSlug(slug) ? [slug] : []));
}

async function isFile(file: string): Promise<boolean> {
  try {
    const stats = await stat(file);

    return stats.isFile();
  } catch {
    return false;
  }
}

async function statIfPresent(file: string): Promise<Stats | undefined> {
  try {
    return await stat(file);
  } catch {
    return undefined;
  }
}

function isFileStat(value: unknown): value is FileStat {
  return (
    Array.isArray(value) &&
    isString(value[0]) &&
    (value.length === 1 ||
      (value.length === 4 &&
        isNumber(value[1]) &&
        isNumber(value[2]) &&
        isNumber(value[3])))
  );
}

function fileStatOf(file: string, stats: Stats | undefined): FileStat {
  return stats === undefined
    ? [file]
    : [file, stats.size, stats.mtimeMs, stats.ctimeMs];
}

function isUnchanged(fileStat: FileStat, stats: Stats | undefined): boolean {
  if (fileStat.length === 1 || stats === undefined) {
    return fileStat.length === 1 && stats === undefined;
  }

  const [, size, mtimeMs, ctimeMs] = fileStat;

  // ctime too: it changes on every write, even one that keeps the size and the mtime.
  return (
    stats.size === size &&
    stats.mtimeMs === mtimeMs &&
    stats.ctimeMs === ctimeMs
  );
}

async function areUnchanged(
  reads: readonly FileStat[],
  root: string
): Promise<boolean> {
  const stats = await Promise.all(
    reads.map(async ([file]) => await statIfPresent(path.resolve(root, file)))
  );

  return reads.every((read, index) => isUnchanged(read, stats[index]));
}

function isFresh(
  document: BuiltDocument,
  root: string
): true | Promise<boolean> {
  return document.reads.length === 0 || areUnchanged(document.reads, root);
}

/** Opens a file, gives it to `read`, and records it, so the transform reruns when it changes. */
type FileReader = <TContents>(
  file: string,
  read: (handle: FileHandle, size: number) => Promise<TContents>
) => Promise<TContents>;

function fileReader(
  root: string,
  recorded: Map<string, FileStat>,
  readFiles: Set<string>
): FileReader {
  function record(relative: string, stats: Stats | undefined) {
    if (!recorded.has(relative)) {
      recorded.set(relative, fileStatOf(relative, stats));
    }
  }

  return async (file, read) => {
    const absolute = path.resolve(root, file);
    const relative = path.relative(root, absolute);
    readFiles.add(absolute);

    let handle: FileHandle;

    try {
      handle = await open(absolute);
    } catch (error) {
      record(relative, await statIfPresent(absolute));

      throw isMissing(error) ? new MissingFileError(file, error) : error;
    }

    try {
      const stats = await handle.stat();
      const contents = await read(handle, stats.size);
      record(relative, stats);

      return contents;
    } finally {
      await handle.close();
    }
  };
}

function wholeFileReader(readWith: FileReader): TransformContext["readFile"] {
  function readFile(file: string): Promise<Uint8Array>;
  function readFile(file: string, encoding: "utf-8"): Promise<string>;
  async function readFile(
    file: string,
    encoding?: "utf-8"
  ): Promise<Uint8Array | string> {
    return await readWith<Uint8Array | string>(
      file,
      async (handle) =>
        await (encoding === undefined
          ? handle.readFile()
          : handle.readFile(encoding))
    );
  }

  return readFile;
}

// Past a JPEG's EXIF block, which holds up to 64 KB and comes before its size.
const HEAD_BYTES = 128 * 1024;

async function readHead(handle: FileHandle): Promise<Buffer> {
  const { buffer, bytesRead } = await handle.read(
    Buffer.allocUnsafe(HEAD_BYTES),
    // An explicit position leaves the handle at the start, so `readFile` still reads the whole file.
    { position: 0 }
  );

  return buffer.subarray(0, bytesRead);
}

/** `image()` for an entry. Reads only the start of a file when that holds the image's size. */
function imageReader(
  readWith: FileReader,
  root: string,
  file: FileInfo | undefined
): TransformContext["image"] {
  const base =
    file === undefined ? root : path.resolve(root, path.dirname(file.path));

  async function image(request: string) {
    const absolute = path.resolve(base, request);
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    let contents: PathedImage | Uint8Array;

    try {
      contents = await readWith<PathedImage | Uint8Array>(
        absolute,
        async (handle, size) =>
          (size > HEAD_BYTES
            ? imageOfHead(await readHead(handle), request, relative)
            : undefined) ?? (await handle.readFile())
      );
    } catch (error) {
      throw error instanceof MissingFileError
        ? new MissingImageError(request, relative, error.cause)
        : error;
    }

    return contents instanceof Uint8Array
      ? imageOf(contents, request, relative)
      : contents;
  }

  return image;
}

function isLoadResult(value: unknown): value is LoadResult {
  return (
    isPlainObject(value) && "entries" in value && Array.isArray(value.entries)
  );
}

/** The types rule these out, but a loader can return untyped data, eg from `fetch`. */
function malformed(
  name: string,
  entry: Entry,
  index: number
): ContentError | undefined {
  if (!isObject(entry)) {
    return new ContentError(
      { collection: name },
      {
        message: `entries[${index}] must be an object with a \`slug\`, eg \`{ slug: "hello" }\`, got ${String(entry)}`,
      }
    );
  }

  if (entry.file !== undefined && !isObject(entry.file)) {
    return new ContentError(
      { collection: name, slug: entry.slug },
      {
        message: `file must be an object with a \`path\`, eg \`{ path: "content/hello.md" }\`, got ${String(entry.file)}. Leave \`file\` out for an entry without one`,
      }
    );
  }

  return undefined;
}

/** Drops slugs the loader no longer returns. Returns whether the cache differs from `before`. */
function pruneCache(
  cache: EntryCache,
  before: EntryCache,
  entries: readonly Entry[]
): boolean {
  const present = new Set(
    entries.flatMap((entry) => (isObject(entry) ? [entry.slug] : []))
  );

  for (const slug of cache.keys()) {
    if (!present.has(slug)) {
      cache.delete(slug);
    }
  }

  return (
    cache.size !== before.size ||
    [...cache].some(([slug, cached]) => before.get(slug) !== cached)
  );
}

function duplicateSlug(
  name: string,
  document: BuiltDocument,
  first: BuiltDocument
): ContentError {
  const used = `slug "${document.slug}" is already used by`;

  if (document.file === undefined) {
    return new ContentError(
      { collection: name, slug: document.slug },
      { message: `${used} another entry. Return a unique slug from the loader` }
    );
  }

  const fix = document.setsSlug
    ? "Change this file's `slug`"
    : "Rename this file, or set a different `slug` in its frontmatter";

  // Located here, only for a duplicate, from the current `locate`: an edit can move the line.
  const position = document.setsSlug ? document.locate?.(["slug"]) : undefined;

  return new ContentError(
    { collection: name, file: document.file },
    {
      ...position,
      message: `${used} ${first.file ?? "another entry"}. ${fix}`,
    }
  );
}

/** What `transform` made of a source, ready for the generated module. */
interface Transformed {
  moduleImages: readonly string[];
  moduleText: string | undefined;
  module: string | undefined;
  output: ContentValue | Skipped;
  reads: FileStat[];
  serialized: Serialized;
}

/** Runs `transform` on a source and builds its document. Throws what `transform` threw, or why its result can't be used. */
async function transformSource(
  name: string,
  collection: CollectionConfig,
  source: Source<object>,
  {
    dev,
    profile,
    readFiles,
    root,
  }: {
    dev: boolean;
    profile?: Profile;
    readFiles: Set<string>;
    root: string;
  }
): Promise<Transformed> {
  profile?.run("transform");
  const recorded = new Map<string, FileStat>();
  const readWith = fileReader(root, recorded, readFiles);

  // Awaited apart from the call, so a profile times only the transform's synchronous part, not other entries' work.
  const pending = timed(profile, "transform", () =>
    collection.transform
      ? collection.transform(source, {
          collection: name,
          dev,
          image: imageReader(readWith, root, source.file),
          readFile: wholeFileReader(readWith),
          skip,
        })
      : {}
  );

  const result: unknown = await pending;

  if (result instanceof Skipped) {
    return {
      moduleImages: [],
      moduleText: undefined,
      module: undefined,
      output: result,
      reads: [...recorded.values()],
      serialized: { images: [], source: "" },
    };
  }

  assertTransformResult(result);

  const { document, moduleImages, moduleText, module } = timed(
    profile,
    "serialize",
    () => buildDocument(source, result, { collection: name, root })
  );

  const moduleSource = isFileModule(result.body)
    ? moduleSourceOf(result.body)
    : undefined;

  if (
    moduleSource?.kind === "file" &&
    !(await isFile(path.resolve(root, moduleSource.path)))
  ) {
    throw new MissingModuleError(moduleSource.path);
  }

  const serialized = timed(profile, "serialize", () => serialize(document));

  return {
    moduleImages,
    moduleText,
    module,
    output: document,
    reads: [...recorded.values()],
    serialized,
  };
}

function failure(
  subject: ContentSubject,
  cause: unknown,
  position?: Position
): EntryResult {
  return {
    errors: [
      new ContentError(
        subject,
        { ...position, message: messageOf(cause) },
        { cause }
      ),
    ],
  };
}

function imagePosition(
  cause: unknown,
  metadata: ContentValue,
  locate: Locate | undefined
): Position | undefined {
  if (!(
    cause instanceof MissingImageError || cause instanceof UnsupportedImageError
  )) {
    return undefined;
  }

  const keys = keysOfString(metadata, cause.path);

  return keys === undefined ? undefined : locate?.(keys);
}

async function buildEntry(
  name: string,
  collection: CollectionConfig,
  entry: Entry,
  {
    broken,
    cache,
    dev,
    entryHash,
    locate,
    metadata,
    profile,
    readFiles,
    root,
    subject,
  }: {
    broken: boolean;
    cache: EntryCache | undefined;
    dev: boolean;
    entryHash: string | undefined;
    locate: Locate | undefined;
    metadata: ContentValue;
    profile: Profile | undefined;
    readFiles: Set<string>;
    root: string;
    subject: ContentSubject;
  }
): Promise<EntryResult> {
  // Awaited apart from the call, like `transform`.
  const validating = timed(
    profile,
    "validate",
    async () => await validate(entry, metadata, collection.schema, locate)
  );

  let validated: ValidateResult;

  try {
    validated = await validating;
  } catch (error) {
    return failure(subject, error);
  }

  if (validated.issues) {
    return {
      errors: validated.issues.map((issue) => new ContentError(subject, issue)),
    };
  }

  if (broken) {
    return { errors: [] };
  }

  const { source } = validated;

  let transformed: Transformed;

  try {
    transformed = await transformSource(name, collection, source, {
      dev,
      profile,
      readFiles,
      root,
    });
  } catch (error) {
    return failure(subject, error, imagePosition(error, metadata, locate));
  }

  const document = {
    ...transformed,
    file: subject.file,
    locate,
    setsSlug: isPlainObject(metadata) && "slug" in metadata,
    slug: source.slug,
  };

  if (entryHash !== undefined) {
    cache?.set(entry.slug, { document, hash: entryHash });
  }

  return { document };
}

async function loadEntry(
  name: string,
  collection: CollectionConfig,
  entry: Entry,
  {
    broken,
    cache,
    dev,
    profile,
    readFiles,
    root,
    stable,
  }: {
    broken: boolean;
    cache?: EntryCache;
    dev: boolean;
    profile?: Profile;
    readFiles: Set<string>;
    root: string;
    stable: boolean;
  }
): Promise<EntryResult> {
  const file = entry.file?.path;
  const subject = { collection: name, file, slug: entry.slug };

  if (!isSlug(entry.slug)) {
    return {
      errors: [
        new ContentError(
          { collection: name, file },
          {
            message: `slug must be a non-empty string, got ${JSON.stringify(entry.slug)}`,
          }
        ),
      ],
    };
  }

  const locate = isLocated(entry) ? entry[LOCATE] : undefined;
  let cached = broken ? undefined : cache?.get(entry.slug);

  // With the current `locate`, not the cached one: the same data can sit on a different line after an edit.
  function reuse(document: BuiltDocument): EntryResult {
    profile?.reuse("transform");

    for (const [relative] of document.reads) {
      readFiles.add(path.resolve(root, relative));
    }

    return { document: { ...document, locate } };
  }

  if (
    stable &&
    cached !== undefined &&
    stableEntryHashes.get(entry) === cached.hash
  ) {
    const fresh = isFresh(cached.document, root);

    if (fresh === true || (await fresh)) {
      return reuse(cached.document);
    }

    cached = undefined;
  }

  let fileInfo: ContentValue;
  let metadata: ContentValue;

  try {
    fileInfo = fileOf(entry);
    metadata = timed(profile, "serialize", () => metadataOf(entry));
  } catch (error) {
    return failure(subject, error);
  }

  // Only worth computing when a later build can reuse the result.
  const entryHash =
    cache === undefined
      ? undefined
      : timed(profile, "hash", () =>
          remembered(entry, entryHashOf(entry, fileInfo, metadata), stable)
        );

  if (cached !== undefined && cached.hash === entryHash) {
    const fresh = isFresh(cached.document, root);

    if (fresh === true || (await fresh)) {
      return reuse(cached.document);
    }
  }

  return await buildEntry(name, collection, entry, {
    broken,
    cache,
    dev,
    entryHash,
    locate,
    metadata,
    profile,
    readFiles,
    root,
    subject,
  });
}

async function loadCollection(
  name: string,
  collection: CollectionConfig,
  root: string,
  {
    cache,
    dev = false,
    onWatch,
    profile,
    readFiles = new Set(),
    rebuilds = false,
    watched = [],
  }: {
    cache?: EntryCache;
    dev?: boolean;
    onWatch?: () => void;
    profile?: Profile;
    readFiles?: Set<string>;
    rebuilds?: boolean;
    /** Receives each `watch` call as it happens, so a caller can match changes while `load` runs. */
    watched?: WatchGroup[];
  } = {}
): Promise<CollectionResult> {
  let loaded: unknown;

  function watch(patterns: Glob | readonly Glob[]) {
    const list = [patterns].flat();
    const base = escapeGlob(root);

    watched.push({
      exclude: list
        .filter((pattern) => pattern.startsWith("!"))
        .map((pattern) => path.resolve(base, pattern.slice(1))),
      include: list
        .filter((pattern) => !pattern.startsWith("!"))
        .map((pattern) => path.resolve(base, pattern)),
    });
    onWatch?.();
  }

  try {
    const context: LoadContext = { collection: name, dev, root, watch };

    // Not in `LoadContext`'s type: only `directory()` reads it.
    if (profile !== undefined) {
      Object.assign(context, { [PROFILE]: profile });
    }

    if (rebuilds) {
      Object.assign(context, { [REBUILDS]: true });
    }

    loaded = await collection.loader.load(context);
  } catch (error) {
    return {
      broken: new Set(),
      cacheChanged: false,
      documents: [],
      errors: [
        new ContentError(
          { collection: name },
          { message: `the loader failed: ${messageOf(error)}` },
          { cause: error }
        ),
      ],
      failed: true,
      readFiles,
      skipped: new Map(),
      warnings: [],
      watched,
    };
  }

  if (!isLoadResult(loaded)) {
    return {
      broken: new Set(),
      cacheChanged: false,
      documents: [],
      errors: [
        new ContentError(
          { collection: name },
          {
            message:
              "the loader's `load` must return an object with an `entries` array, eg `{ entries: [] }`",
          }
        ),
      ],
      failed: true,
      readFiles,
      skipped: new Map(),
      warnings: [],
      watched,
    };
  }

  const errors = (loaded.issues ?? []).map(
    ({ cause, file, slug, ...issue }) =>
      new ContentError({ collection: name, file, slug }, issue, { cause })
  );

  // An entry a loader reported an issue for is still validated, so all of its problems show, but it is left out.
  const reported = new Set(
    (loaded.issues ?? []).map(({ file, slug }) =>
      file === undefined ? `slug:${slug}` : `file:${file}`
    )
  );

  const before = new Map(cache);
  const stable = hasStableEntries(collection.loader.load);

  const results = await Promise.all(
    loaded.entries.map(async (entry, index): Promise<EntryResult> => {
      const error = malformed(name, entry, index);

      if (error !== undefined) {
        return { errors: [error] };
      }

      const key =
        entry.file === undefined
          ? `slug:${entry.slug}`
          : `file:${entry.file.path}`;

      return await loadEntry(name, collection, entry, {
        broken: reported.has(key),
        cache,
        dev,
        profile,
        readFiles,
        root,
        stable,
      });
    })
  );

  const cacheChanged =
    cache !== undefined && pruneCache(cache, before, loaded.entries);

  const bySlug = new Map<string, BuiltDocument>();
  const documents: BuiltDocument[] = [];
  const broken = new Set<string>();
  const skipped = new Map<string, string | undefined>();

  for (const [index, result] of results.entries()) {
    if (result.errors) {
      errors.push(...result.errors);
      const slug = loaded.entries[index]?.slug;

      if (isSlug(slug)) {
        broken.add(slug);
      }

      continue;
    }

    const { document } = result;

    if (document.output instanceof Skipped) {
      skipped.set(document.slug, document.output[REASON]);
      continue;
    }

    const first = bySlug.get(document.slug);

    if (first !== undefined) {
      errors.push(duplicateSlug(name, document, first));
      continue;
    }

    bySlug.set(document.slug, document);
    documents.push(document);
  }

  return {
    broken: new Set([...broken, ...reportedSlugs(loaded.issues)]),
    cacheChanged,
    documents,
    errors,
    failed: false,
    readFiles,
    skipped,
    warnings: [...(loaded.warnings ?? [])],
    watched,
  };
}

export {
  type BuiltDocument,
  type CollectionResult,
  type EntryCache,
  type FileStat,
  fileStatOf,
  isFile,
  isFileStat,
  isUnchanged,
  loadCollection,
  type WatchGroup,
};
