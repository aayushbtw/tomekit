import { hash } from "node:crypto";

import { imagePathOf, isImage } from "./image";
import { isNumber } from "./kind";
import { isFields, isList, isMap, isSet } from "./value";
import type { ContentValue } from "./value";

/** Lets a bundler drop a call whose result is unused, eg a collection nobody imports. */
const PURE = "/*#__PURE__*/";

/**
 * A value as JSON text, when `JSON.parse` rebuilds it exactly, or else as
 * JavaScript source, so values JSON would drop or change (Dates, Maps, NaN,
 * `undefined`) come back as they went in. `images` are the files the source
 * imports, relative to the root, in the order it first names them.
 */
type Serialized =
  | { json: string }
  | { images: readonly string[]; source: string };

/** A Date in a document. */
interface DateAt {
  /** The keys down to what holds it, and its own key, as `restoreDates` reads them. */
  at: string;
  /** `null` for an invalid Date, as JSON writes it. */
  time: number | null;
}

/** A document, which can also be JSON text with some Dates to put back. */
type SerializedDocument =
  | Serialized
  | { dates: readonly DateAt[]; json: string };

/** The name an image's import is bound to. From its path alone, so cached source stays valid; `_` is kept for generated names. */
function importNameOf(image: string): string {
  return `_image_${hash("sha1", image, "hex").slice(0, 16)}`;
}

function dateAt(date: Date, path: readonly string[]): DateAt {
  const time = date.getTime();

  return {
    at: `${JSON.stringify(path.slice(0, -1))},${JSON.stringify(path.at(-1))}`,
    time: Number.isNaN(time) ? null : time,
  };
}

/**
 * Whether `JSON.parse(JSON.stringify(value))` gives the same value back.
 * Checks without building any text. With `dates`, a Date passes too and is
 * added there. `path` is one stack shared by the whole walk.
 */
function isJson(
  value: ContentValue,
  dates?: DateAt[],
  path: string[] = []
): boolean {
  if (value === undefined || isImage(value)) {
    return false;
  }

  if (isNumber(value)) {
    return Number.isFinite(value) && !Object.is(value, -0);
  }

  if (isList(value)) {
    for (let index = 0; index < value.length; index += 1) {
      path.push(String(index));

      // `JSON.parse` would read a hole back as `null`.
      if (!(index in value && isJson(value[index], dates, path))) {
        return false;
      }

      path.pop();
    }

    return true;
  }

  if (isFields(value)) {
    for (const [key, entry] of Object.entries(value)) {
      path.push(key);

      if (!isJson(entry, dates, path)) {
        return false;
      }

      path.pop();
    }

    return true;
  }

  if (value instanceof Date && dates !== undefined) {
    dates.push(dateAt(value, path));

    return true;
  }

  return !(
    isMap(value) ||
    isSet(value) ||
    value instanceof Date ||
    value instanceof URL ||
    value instanceof RegExp
  );
}

// Single quotes, so the JSON's many `"` need no escaping.
function quoted(json: string): string {
  return `'${json.replaceAll(/['\\]/gu, "\\$&")}'`;
}

/** JavaScript source for one serialized value. `JSON.parse` of a string loads about twice as fast in V8 as the same object literal. */
function sourceOf(serialized: Serialized): string {
  return "json" in serialized
    ? `${PURE}JSON.parse(${quoted(serialized.json)})`
    : serialized.source;
}

/** JavaScript source for an array of documents: one `JSON.parse` when every item is JSON, and `_restoreDates` around it when any holds Dates. */
function listSource(items: readonly SerializedDocument[]): string {
  const json = items.flatMap((item) => ("json" in item ? [item.json] : []));

  const list =
    json.length === items.length
      ? sourceOf({ json: `[${json.join(",")}]` })
      : `[${items.map(sourceOf).join(",")}]`;

  const byPath = new Map<
    string,
    { indexes: number[]; times: DateAt["time"][] }
  >();

  for (const [index, item] of items.entries()) {
    for (const { at, time } of "dates" in item ? item.dates : []) {
      const found = byPath.get(at) ?? { indexes: [], times: [] };
      found.indexes.push(index);
      found.times.push(time);
      byPath.set(at, found);
    }
  }

  if (byPath.size === 0) {
    return list;
  }

  const dates = [...byPath].map(
    ([at, { indexes, times }]) => `[${at},${JSON.stringify([indexes, times])}]`
  );

  return `${PURE}_restoreDates(${list},${sourceOf({ json: `[${dates.join(",")}]` })})`;
}

function number(value: number): string {
  if (Number.isNaN(value)) {
    return "NaN";
  }

  if (!Number.isFinite(value)) {
    return value > 0 ? "Infinity" : "-Infinity";
  }

  return Object.is(value, -0) ? "-0" : String(value);
}

function write(value: ContentValue, images: Set<string>): string {
  if (value === undefined) {
    return "undefined";
  }

  if (isNumber(value)) {
    return number(value);
  }

  if (isList(value)) {
    const items = Array.from({ length: value.length }, (_, index) =>
      index in value ? write(value[index], images) : ""
    );

    // A trailing hole needs its own comma: `[1,,]` has two items, `[1,]` one.
    const trailing =
      value.length > 0 && !(value.length - 1 in value) ? "," : "";

    return `[${items.join(",")}${trailing}]`;
  }

  if (isFields(value)) {
    const image = isImage(value) ? imagePathOf(value) : undefined;

    if (image !== undefined) {
      images.add(image);
    }

    // Computed keys, so a `__proto__` key stays a key instead of setting the prototype.
    const entries = Object.entries(value).map(([key, entry]) =>
      key === "src" && image !== undefined
        ? `["src"]:${importNameOf(image)}`
        : `[${JSON.stringify(key)}]:${write(entry, images)}`
    );

    return `{${entries.join(",")}}`;
  }

  if (isMap(value)) {
    const pairs = [...value].map(
      ([key, entry]) => `[${write(key, images)},${write(entry, images)}]`
    );

    return `${PURE}new Map([${pairs.join(",")}])`;
  }

  if (isSet(value)) {
    const entries = [...value].map((entry) => write(entry, images));

    return `${PURE}new Set([${entries.join(",")}])`;
  }

  if (value instanceof Date) {
    return `${PURE}new Date(${number(value.getTime())})`;
  }

  if (value instanceof URL) {
    return `${PURE}new URL(${JSON.stringify(value.href)})`;
  }

  if (value instanceof RegExp) {
    return `${PURE}new RegExp(${JSON.stringify(value.source)},${JSON.stringify(value.flags)})`;
  }

  return JSON.stringify(value);
}

function serialize(value: ContentValue): Serialized {
  if (isJson(value)) {
    return { json: JSON.stringify(value) };
  }

  const images = new Set<string>();
  const source = write(value, images);

  return { images: [...images], source };
}

/** Like `serialize`, but Dates don't cost a document its JSON text. */
function serializeDocument(document: ContentValue): SerializedDocument {
  const dates: DateAt[] = [];

  if (!isJson(document, dates)) {
    return serialize(document);
  }

  const json = JSON.stringify(document);

  return dates.length === 0 ? { json } : { dates, json };
}

export {
  importNameOf,
  listSource,
  PURE,
  serialize,
  type Serialized,
  serializeDocument,
  type SerializedDocument,
  sourceOf,
};
