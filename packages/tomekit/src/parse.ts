import path from "node:path";

import {
  constructFromEvents,
  CORE_SCHEMA,
  EVENT_ID,
  getScalarValue,
  parseEvents,
  SCALAR_STYLE,
  YAMLException,
} from "js-yaml";
import type { Event } from "js-yaml";

import type { Issue } from "./errors";
import type { Entry, FileInfo } from "./index";
import { isString } from "./kind";
import { isPlainObject } from "./value";

const FRONTMATTER = /^---\r?\n(?:(?<data>[\s\S]*?)\r?\n)?---(?:\r?\n|$)/u;

const EXTENSION = /\.[^./]+$/u;

/** Where a key is written in a file. `line` and `column` start at 1. */
interface Position {
  column: number;
  line: number;
}

/** Where a key of an entry's metadata is written, as deep as the key path exists. */
type Locate = (keys: readonly string[]) => Position | undefined;

// A symbol key keeps the locator off the public `Entry` and out of the entry's hash. From the registry,
// because the config imports `directory()` through Vite's module runner, a different copy of this module.
const LOCATE = Symbol.for("tomekit.locate");

interface LocatedEntry extends Entry<FileInfo> {
  readonly [LOCATE]: Locate;
}

function isLocated(entry: Entry): entry is LocatedEntry {
  return LOCATE in entry;
}

type Format = "data" | "markdown";

const FORMATS = new Map<string, Format>([
  ["", "markdown"],
  [".markdown", "markdown"],
  [".md", "markdown"],
  [".mdx", "markdown"],
  [".json", "data"],
  [".yaml", "data"],
  [".yml", "data"],
]);

function formatOf(file: string): Format | undefined {
  return FORMATS.get(
    EXTENSION.exec(path.basename(file))?.[0].toLowerCase() ?? ""
  );
}

/** Makes a slug from a file's path inside its directory, eg `guides/setup.md`. */
type SlugOf = (file: string) => string;

interface ParseInput {
  /** Relative to the collection directory, eg `guides/setup.md`. */
  file: string;
  /** Relative to the project root. */
  filePath: string;
  format: Format;
  slug?: SlugOf | undefined;
  /** The file's full text, frontmatter included. */
  text: string;
}

/** The file's entry, unless its YAML does not parse, and what is wrong with it. An entry with issues is still validated, so every problem shows, but left out. */
interface ParseResult {
  entry: LocatedEntry | undefined;
  issues: Issue[];
}

function position(text: string, offset: number): Position {
  const before = text.slice(0, offset);

  return {
    column: offset - before.lastIndexOf("\n"),
    line: before.split("\n").length,
  };
}

function isSlug(value: unknown): value is string {
  return isString(value) && value !== "";
}

function isCollection(event: Event | undefined): boolean {
  return event?.type === EVENT_ID.MAPPING || event?.type === EVENT_ID.SEQUENCE;
}

/** The index just past the node whose event is at `index`, children included. */
function skipNode(events: readonly Event[], index: number): number {
  let depth = 0;
  let next = index;

  do {
    const event = events[next];

    if (isCollection(event)) {
      depth += 1;
    } else if (event?.type === EVENT_ID.POP) {
      depth -= 1;
    }

    next += 1;
  } while (depth > 0 && next < events.length);

  return next;
}

/** Where the node whose event is at `index` starts, quotes included. */
function startOf(events: readonly Event[], index: number): number | undefined {
  const event = events[index];

  switch (event?.type) {
    case EVENT_ID.MAPPING:
    case EVENT_ID.SEQUENCE: {
      return event.start;
    }

    case EVENT_ID.SCALAR: {
      const quoted =
        event.style === SCALAR_STYLE.SINGLE_QUOTED ||
        event.style === SCALAR_STYLE.DOUBLE_QUOTED;

      return quoted ? event.valueStart - 1 : event.valueStart;
    }

    case EVENT_ID.ALIAS: {
      // `anchorStart` is after the `*`.
      return event.anchorStart - 1;
    }

    default: {
      return undefined;
    }
  }
}

/** The index of the value for `key` in the mapping whose event is at `index`, and of its key. */
function pairOf(
  events: readonly Event[],
  source: string,
  index: number,
  key: string
): { key: number; value: number } | undefined {
  let next = index + 1;

  while (next < events.length && events[next]?.type !== EVENT_ID.POP) {
    const event = events[next];
    const value = skipNode(events, next);

    if (
      event?.type === EVENT_ID.SCALAR &&
      getScalarValue(source, event) === key
    ) {
      return { key: next, value };
    }

    next = skipNode(events, value);
  }

  return undefined;
}

/** The index of item `key` in the sequence whose event is at `index`. */
function itemOf(
  events: readonly Event[],
  index: number,
  key: string
): number | undefined {
  const target = Number(key);
  let next = index + 1;

  for (let item = 0; next < events.length; item += 1) {
    if (events[next]?.type === EVENT_ID.POP) {
      return undefined;
    }

    if (item === target) {
      return next;
    }

    next = skipNode(events, next);
  }

  return undefined;
}

/** The offset of the key or item at `keys`, as deep as the frontmatter goes. */
function offsetOf(
  events: readonly Event[],
  source: string,
  keys: readonly string[]
): number | undefined {
  // The first event opens the document; its content is the next one.
  let index = 1;
  let offset = startOf(events, index);

  for (const key of keys) {
    const type = events[index]?.type;

    if (type === EVENT_ID.MAPPING) {
      const pair = pairOf(events, source, index, key);

      if (pair === undefined) {
        break;
      }

      offset = startOf(events, pair.key);
      index = pair.value;
    } else if (type === EVENT_ID.SEQUENCE) {
      const item = itemOf(events, index, key);

      if (item === undefined) {
        break;
      }

      offset = startOf(events, item);
      index = item;
    } else {
      break;
    }
  }

  return offset;
}

/** Parses the YAML again only on `locate`, eg for an issue, so a build doesn't hold every file's events. */
class YamlLocator {
  readonly #firstLine: number;
  readonly #yaml: string;
  #events: Event[] | undefined;

  constructor(yaml: string, firstLine: number) {
    this.#yaml = yaml;
    this.#firstLine = firstLine;
  }

  at(offset: number | undefined): Position {
    if (offset === undefined) {
      return { column: 1, line: 1 };
    }

    const { column, line } = position(this.#yaml, offset);

    return { column, line: line + this.#firstLine - 1 };
  }

  locate(keys: readonly string[]): Position {
    this.#events ??= parseEvents(this.#yaml, {});

    return this.at(offsetOf(this.#events, this.#yaml, keys));
  }
}

function readYaml(
  source: string,
  subject: string
):
  | { issue?: undefined; value: unknown }
  | { issue: { message: string; offset: number | undefined } } {
  let documents: unknown[];

  try {
    documents = constructFromEvents(parseEvents(source, {}), {
      schema: CORE_SCHEMA,
      source,
    });
  } catch (error) {
    if (error instanceof YAMLException) {
      return {
        issue: { message: error.reason, offset: error.mark?.position },
      };
    }

    throw error;
  }

  if (documents.length > 1) {
    return {
      issue: {
        message: `${subject} must be one YAML document. Remove the \`...\` or \`---\` inside it`,
        offset: undefined,
      },
    };
  }

  return { value: documents[0] };
}

function withoutBom(text: string): string {
  // Editors that save a byte order mark put it before the opening `---`, which would hide the frontmatter.
  return text.startsWith("﻿") ? text.slice(1) : text;
}

function notKeys(subject: string, isList: boolean): string {
  return `${subject} must be keys and values, eg "title: Hello", not ${isList ? "a list" : "a single value"}`;
}

interface Split {
  body: string;
  locate: Locate;
  locator: YamlLocator;
  subject: string;
  yaml: string | undefined;
}

function split(format: Format, text: string): Split {
  if (format === "data") {
    const locator = new YamlLocator(text, 1);

    return {
      body: "",
      locate: (keys) => locator.locate(keys),
      locator,
      subject: "a data file",
      yaml: text,
    };
  }

  const match = FRONTMATTER.exec(text);
  const yaml = match?.groups?.data;

  // Frontmatter starts on the line after the opening `---`.
  const locator = new YamlLocator(yaml ?? "", 2);

  function locate(keys: readonly string[]): Position | undefined {
    if (match === null) {
      return undefined;
    }

    return yaml === undefined ? locator.at(undefined) : locator.locate(keys);
  }

  return {
    body: match ? text.slice(match[0].length) : text,
    locate,
    locator,
    subject: "frontmatter",
    yaml,
  };
}

function pathSlug(file: string, slugOf: SlugOf | undefined) {
  const relative = file.replaceAll(path.sep, "/");
  const fallback = relative.replace(EXTENSION, "");

  if (slugOf === undefined) {
    return { issues: [], slug: fallback };
  }

  const slug = slugOf(relative);

  return isSlug(slug)
    ? { issues: [], slug }
    : {
        issues: [
          {
            message: `\`slug\` returned ${JSON.stringify(slug)} for this file, but a slug must be a non-empty string. Fix the \`slug\` option of \`directory()\``,
          },
        ],
        slug: fallback,
      };
}

function parse({
  file,
  filePath,
  format,
  slug: slugOf,
  text,
}: ParseInput): ParseResult {
  const { body, locate, locator, subject, yaml } = split(
    format,
    withoutBom(text)
  );

  const read = yaml === undefined ? undefined : readYaml(yaml, subject);

  if (read?.issue !== undefined) {
    const { message, offset } = read.issue;

    return { entry: undefined, issues: [{ ...locator.at(offset), message }] };
  }

  // Not checked here: `loadCollection` checks every entry, and YAML aliases can still make a cycle.
  const metadata: unknown = read?.value ?? {};

  const written =
    isPlainObject(metadata) && "slug" in metadata ? metadata.slug : undefined;

  const metadataIssues = isPlainObject(metadata)
    ? []
    : [
        {
          ...locate([]),
          message: notKeys(subject, Array.isArray(metadata)),
        },
      ];

  const slugIssues =
    written === undefined || isSlug(written)
      ? []
      : [
          {
            ...locate(["slug"]),
            message:
              'slug: must be a non-empty string, eg "hello-world". Remove it to use the file path instead',
          },
        ];

  const slug = isSlug(written)
    ? { issues: [], slug: written }
    : pathSlug(file, slugOf);

  return {
    issues: [...metadataIssues, ...slugIssues, ...slug.issues],
    entry: {
      body,
      file: { path: filePath },
      [LOCATE]: locate,
      metadata: isPlainObject(metadata) ? metadata : {},
      slug: slug.slug,
    },
  };
}

/** While the file has issues, its entries are still validated, then left out. */
interface ParsedEntries {
  entries: LocatedEntry[];
  issues: Issue[];
}

function parseEntries({
  filePath,
  text: raw,
}: {
  /** Relative to the project root. */
  filePath: string;
  text: string;
}): ParsedEntries {
  const text = withoutBom(raw);
  const locator = new YamlLocator(text, 1);
  const read = readYaml(text, "a data file");
  const parsed: ParsedEntries = { entries: [], issues: [] };

  if (read.issue !== undefined) {
    const { message, offset } = read.issue;

    parsed.issues.push({ ...locator.at(offset), message });

    return parsed;
  }

  function report(where: Position, message: string) {
    parsed.issues.push({ ...where, message });
  }

  function placed(
    at: string
  ): Pick<LocatedEntry, "body" | "file" | typeof LOCATE> {
    return {
      body: "",
      file: { path: filePath },
      [LOCATE]: (keys) => locator.locate([at, ...keys]),
    };
  }

  const { value } = read;

  if (Array.isArray(value)) {
    const firstAtBySlug = new Map<string, string>();

    for (const [index, item] of value.entries()) {
      const at = String(index);

      if (!isPlainObject(item)) {
        report(locator.locate([at]), notKeys("an entry", Array.isArray(item)));
        continue;
      }

      if (!("slug" in item)) {
        report(
          locator.locate([at]),
          'each entry in a list needs a slug, eg "slug: hello". Add one, or key the entries by slug'
        );
        continue;
      }

      const { slug } = item;

      if (!isSlug(slug)) {
        report(
          locator.locate([at, "slug"]),
          'slug: must be a non-empty string, eg "hello-world"'
        );
        continue;
      }

      const first = firstAtBySlug.get(slug);

      if (first !== undefined) {
        const { line } = locator.locate([first, "slug"]);

        report(
          locator.locate([at, "slug"]),
          `slug "${slug}" is already used by the entry on line ${line}. Change one of them`
        );
        continue;
      }

      firstAtBySlug.set(slug, at);
      parsed.entries.push({ ...placed(at), metadata: item, slug });
    }
  } else if (isPlainObject(value)) {
    for (const [slug, item] of Object.entries(value)) {
      if (!isPlainObject(item)) {
        report(
          locator.locate([slug]),
          notKeys("an entry", Array.isArray(item))
        );
      } else if ("slug" in item) {
        report(
          locator.locate([slug, "slug"]),
          `slug: a map's keys are its slugs, so this entry's slug is "${slug}". Remove this one`
        );
      } else {
        parsed.entries.push({ ...placed(slug), metadata: item, slug });
      }
    }
  } else if (value !== undefined && value !== null) {
    report(
      locator.locate([]),
      "a data file must be a list or a map of entries, not a single value"
    );
  }

  return parsed;
}

export {
  formatOf,
  isLocated,
  type Locate,
  LOCATE,
  type LocatedEntry,
  parse,
  parseEntries,
  type ParseResult,
  type Position,
  type SlugOf,
};
