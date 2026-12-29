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

const FRONTMATTER =
  /^---[ \t]*\r?\n(?:(?<data>[\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/u;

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

interface ParseInput {
  /** Relative to the collection directory, eg `guides/setup.md`. */
  file: string;
  /** Relative to the project root. */
  filePath: string;
  format: Format;
  slug?: ((file: string) => string) | undefined;
  /** The file's full text, frontmatter included. */
  text: string;
}

/** The file's entry, unless its YAML does not parse, and what is wrong with it. An entry with issues is still validated, so every problem shows, but left out. */
interface ParseResult {
  entry: LocatedEntry | undefined;
  issues: Issue[];
}

/** The offset each line starts at, found as far as the last lookup needed. */
interface Lines {
  /** The first line start not in `starts`, or 0 when there are no more. */
  next: number;
  starts: number[];
}

/** The index of the line `offset` is on. */
function lineAt(text: string, lines: Lines, offset: number): number {
  const { starts } = lines;

  while (lines.next > 0 && lines.next <= offset) {
    starts.push(lines.next);
    lines.next = text.indexOf("\n", lines.next) + 1;
  }

  let line = 0;
  let end = starts.length;

  while (end - line > 1) {
    const middle = Math.floor((line + end) / 2);

    if ((starts[middle] ?? 0) <= offset) {
      line = middle;
    } else {
      end = middle;
    }
  }

  return line;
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

/** The children of a mapping or sequence, found as far as the last lookup needed. */
interface Children<Found> {
  found: Found;
  /** The index of the first event not looked at yet. */
  next: number;
}

/** A file's YAML events, and the children found so far, by the index of the mapping or sequence they are in. */
interface EventIndex {
  events: readonly Event[];
  items: Map<number, Children<number[]>>;
  keys: Map<number, Children<Map<string, number>>>;
  source: string;
}

/** The index of the scalar key `key` in the mapping whose event is at `index`. Its value is the next event. */
function keyOf(
  { events, keys, source }: EventIndex,
  index: number,
  key: string
): number | undefined {
  const children: Children<Map<string, number>> = keys.get(index) ?? {
    found: new Map(),
    next: index + 1,
  };

  const { found } = children;

  keys.set(index, children);

  while (!found.has(key)) {
    const event = events[children.next];

    if (event === undefined || event.type === EVENT_ID.POP) {
      return undefined;
    }

    if (event.type === EVENT_ID.SCALAR) {
      const name = getScalarValue(source, event);

      if (!found.has(name)) {
        found.set(name, children.next);
      }
    }

    children.next = skipNode(events, skipNode(events, children.next));
  }

  return found.get(key);
}

/** The index of item `key` in the sequence whose event is at `index`. */
function itemOf(
  { events, items }: EventIndex,
  index: number,
  key: string
): number | undefined {
  const target = Number(key);

  const children: Children<number[]> = items.get(index) ?? {
    found: [],
    next: index + 1,
  };

  const { found } = children;

  items.set(index, children);

  while (found.length <= target) {
    const event = events[children.next];

    if (event === undefined || event.type === EVENT_ID.POP) {
      return undefined;
    }

    found.push(children.next);
    children.next = skipNode(events, children.next);
  }

  return found[target];
}

/** The offset of the key or item at `keys`, as deep as the frontmatter goes. */
function offsetOf(
  eventIndex: EventIndex,
  keys: readonly string[]
): number | undefined {
  const { events } = eventIndex;

  // The first event opens the document; its content is the next one.
  let index = 1;
  let offset = startOf(events, index);

  for (const key of keys) {
    const type = events[index]?.type;

    if (type === EVENT_ID.MAPPING) {
      const found = keyOf(eventIndex, index, key);

      if (found === undefined) {
        break;
      }

      offset = startOf(events, found);
      index = found + 1;
    } else if (type === EVENT_ID.SEQUENCE) {
      const item = itemOf(eventIndex, index, key);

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
  #index: EventIndex | undefined;
  #lines: Lines | undefined;

  constructor(yaml: string, firstLine: number) {
    this.#yaml = yaml;
    this.#firstLine = firstLine;
  }

  at(offset: number | undefined): Position {
    if (offset === undefined) {
      return { column: 1, line: 1 };
    }

    this.#lines ??= { next: this.#yaml.indexOf("\n") + 1, starts: [0] };

    const line = lineAt(
      this.#yaml,
      this.#lines,
      // js-yaml gives an empty node the offset -1, counted here from the end of the text.
      offset < 0 ? this.#yaml.length + offset : offset
    );

    return {
      column: offset - (this.#lines.starts[line] ?? 0) + 1,
      line: line + this.#firstLine,
    };
  }

  locate(keys: readonly string[]): Position {
    this.#index ??= {
      events: parseEvents(this.#yaml, {}),
      items: new Map(),
      keys: new Map(),
      source: this.#yaml,
    };

    return this.at(offsetOf(this.#index, keys));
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

function pathSlug(
  file: string,
  slugOf: ((file: string) => string) | undefined
) {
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
      if (!isSlug(slug)) {
        report(
          locator.locate([slug]),
          "a map's keys are its slugs, so a key can't be empty. Name this one, eg \"hello-world\""
        );
      } else if (!isPlainObject(item)) {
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
  isSlug,
  type Locate,
  LOCATE,
  type LocatedEntry,
  parse,
  parseEntries,
  pathSlug,
  type Position,
};
