import path from "node:path";

import { parseEvents } from "js-yaml";
import type { Event } from "js-yaml";
import { describe, expect, it, vi } from "vite-plus/test";

import { LOCATE, parse, parseEntries } from "../src/parse";

vi.mock(import("js-yaml"), { spy: true });

function parseText(text: string, file = "hello.md") {
  return parse({
    file,
    filePath: path.join("content/posts", file),
    format: "markdown",
    text,
  });
}

function entryOf(text: string, file?: string) {
  const result = parseText(text, file);

  if (result.entry === undefined || result.issues.length > 0) {
    throw new Error(`expected an entry, got ${JSON.stringify(result.issues)}`);
  }

  return result.entry;
}

describe(parse, () => {
  it("reads frontmatter and body written with CRLF line endings", () => {
    expect(entryOf("---\r\ntitle: Hello\r\n---\r\nBody")).toMatchObject({
      body: "Body",
      metadata: { title: "Hello" },
    });
  });

  it.each([
    ["opening", "--- \t\ntitle: Hello\n---\nBody"],
    ["closing", "---\ntitle: Hello\n--- \t\nBody"],
  ])("reads frontmatter with spaces after the %s fence", (_fence, text) => {
    const entry = entryOf(text);

    expect(entry).toMatchObject({ body: "Body", metadata: { title: "Hello" } });
    expect(entry[LOCATE](["title"])).toStrictEqual({ column: 1, line: 2 });
  });

  it("reads frontmatter after a byte order mark", () => {
    const entry = entryOf("﻿---\ntitle: Hello\n---\nBody");

    expect(entry).toMatchObject({ body: "Body", metadata: { title: "Hello" } });
    expect(entry[LOCATE](["title"])).toStrictEqual({ column: 1, line: 2 });
  });

  it.each([
    ["a list", "- a\n- b"],
    ["a single value", "hello"],
  ])("reports frontmatter that is %s instead of keys", (kind, yaml) => {
    expect(parseText(`---\n${yaml}\n---\n`)).toMatchObject({
      entry: { metadata: {} },
      issues: [
        {
          column: 1,
          line: 2,
          message: `frontmatter must be keys and values, eg "title: Hello", not ${kind}`,
        },
      ],
    });
  });

  it("reads frontmatter that is null as empty", () => {
    expect(parseText("---\nnull\n---\n")).toMatchObject({
      entry: { metadata: {} },
      issues: [],
    });
  });

  it("slugs a nested file by its path without the extension", () => {
    const entry = entryOf(
      "---\ntitle: Setup\n---\n",
      path.join("guides", "setup.draft.md")
    );

    expect(entry).toMatchObject({
      file: { path: "content/posts/guides/setup.draft.md" },
      slug: "guides/setup.draft",
    });
  });

  it("reads a frontmatter slug and keeps it in the metadata", () => {
    expect(entryOf("---\ntitle: Hello\nslug: hi\n---\n")).toMatchObject({
      metadata: { slug: "hi", title: "Hello" },
      slug: "hi",
    });
  });

  it.each(['""', "42", ""])(
    "reports a frontmatter slug of %j and falls back to the file path",
    (slug) => {
      expect(
        parseText(`---\ntitle: Hello\nslug: ${slug}\n---\n`)
      ).toMatchObject({
        entry: { slug: "hello" },
        issues: [
          {
            column: 1,
            line: 3,
            message:
              'slug: must be a non-empty string, eg "hello-world". Remove it to use the file path instead',
          },
        ],
      });
    }
  );

  it("points at the YAML that does not parse", () => {
    expect(parseText("---\ntitle: [unclosed\n---\n")).toMatchObject({
      entry: undefined,
      issues: [{ column: 17, line: 2 }],
    });
  });

  it("reports frontmatter with more than one YAML document", () => {
    expect(parseText("---\ntitle: A\n...\ntitle: B\n---\n")).toMatchObject({
      entry: undefined,
      issues: [
        {
          column: 1,
          line: 1,
          message:
            "frontmatter must be one YAML document. Remove the `...` or `---` inside it",
        },
      ],
    });
  });

  it("locates quoted keys at their opening quote, and items inside flow lists", () => {
    const entry = entryOf(
      "---\n\"title\": A\n'slug': b\ntags: [one, 'two']\n---\n"
    );

    expect(entry[LOCATE](["title"])).toStrictEqual({ column: 1, line: 2 });
    expect(entry[LOCATE](["slug"])).toStrictEqual({ column: 1, line: 3 });
    expect(entry[LOCATE](["tags", "1"])).toStrictEqual({ column: 13, line: 4 });
  });

  it("has no positions when there is no frontmatter", () => {
    const entry = entryOf("Just a body");

    expect(entry.metadata).toStrictEqual({});
    expect(entry[LOCATE](["title"])).toBeUndefined();
  });

  it("locates a missing nested key at its deepest parent", () => {
    const entry = entryOf("---\ntitle: A\nmeta:\n  tags: []\n---\n");

    expect(entry[LOCATE](["meta", "author"])).toStrictEqual({
      column: 1,
      line: 3,
    });
  });

  it("stops at a scalar, or at a list item that does not exist", () => {
    const entry = entryOf("---\ntitle: A\ntags:\n  - one\n---\n");

    expect(entry[LOCATE](["title", "x"])).toStrictEqual({ column: 1, line: 2 });
    expect(entry[LOCATE](["tags", "3"])).toStrictEqual({ column: 1, line: 3 });
    expect(entry[LOCATE](["tags", "0"])).toStrictEqual({ column: 5, line: 4 });
  });

  it("locates a key in empty frontmatter at the opening line", () => {
    expect(entryOf("---\n\n---\n")[LOCATE](["title"])).toStrictEqual({
      column: 1,
      line: 1,
    });
  });

  it("locates a key in a frontmatter block with no lines at the opening line", () => {
    expect(entryOf("---\n---\n")[LOCATE](["title"])).toStrictEqual({
      column: 1,
      line: 1,
    });
  });

  it("locates the whole frontmatter at its first line", () => {
    expect(entryOf("---\ntitle: A\n---\n")[LOCATE]([])).toStrictEqual({
      column: 1,
      line: 2,
    });
  });
});

function onRead(event: Event, read: () => void) {
  const { type } = event;

  Object.defineProperty(event, "type", {
    get() {
      read();

      return type;
    },
  });
}

/** How many times `run` reads a YAML event. */
async function eventReads(run: () => void): Promise<number> {
  const { parseEvents: original } =
    await vi.importActual<typeof import("js-yaml")>("js-yaml");

  let reads = 0;

  function count() {
    reads += 1;
  }

  vi.mocked(parseEvents).mockImplementation((input, options) => {
    const events = original(input, options);

    for (const event of events) {
      onRead(event, count);
    }

    return events;
  });

  try {
    run();
  } finally {
    vi.mocked(parseEvents).mockImplementation(original);
  }

  return reads;
}

describe(parseEntries, () => {
  it.each([
    ["a map", (at: number) => `entry-${at}:\n  name: 1\n`],
    ["a list", (at: number) => `- slug: entry-${at}\n  name: 1\n`],
    ["a list with no slugs", (at: number) => `- name: ${at}\n`],
  ])(
    "reads the YAML a fixed number of times when every entry of %s is broken",
    async (_, entry) => {
      async function readsFor(count: number) {
        const text = Array.from({ length: count }, (__, at) => entry(at));

        return await eventReads(() => {
          const { entries } = parseEntries({
            filePath: "data/authors.yaml",
            text: text.join(""),
          });

          for (const located of entries) {
            located[LOCATE](["name"]);
          }
        });
      }

      const reads = await readsFor(100);

      await expect(readsFor(1000)).resolves.toBeLessThan(reads * 11);
    }
  );

  it.each([
    ["CRLF line endings", "a:\r\n  x: 1\r\nb:\r\n  x: 1\r\n", 4, 3],
    ["lone CR line endings", "a:\r  x: 1\rb:\r  x: 1\r", 1, 16],
    ["a byte order mark", "\uFEFFb: { x: 1 }\n", 1, 6],
    ["an emoji on the same line", "b: { e: 😀, x: 1 }\n", 1, 13],
    ["a multi-line string", "b:\n  e: |\n    x: 1\n\n  x: 1\n", 5, 3],
    ["an anchor and a merge key", "a: &a { x: 1 }\nb: { <<: *a }\n", 2, 1],
  ])("locates a key after %s", (_, text, line, column) => {
    const { entries } = parseEntries({ filePath: "data/authors.yaml", text });
    const entry = entries.find(({ slug }) => slug === "b");

    expect(entry?.[LOCATE](["x"])).toStrictEqual({ column, line });
  });

  it.each([
    ["in block YAML", 'ada: { x: 1 }\n"":\n  x: 1\n', 2, 1],
    ["in a flow map", "{ ada: { x: 1 }, '': { x: 1 } }\n", 1, 18],
    ["whose entry has a slug", '"": { slug: ada }\n', 1, 1],
  ])("reports an empty key %s at its line", (_, text, line, column) => {
    const { issues } = parseEntries({ filePath: "data/authors.yaml", text });

    expect(issues).toStrictEqual([
      {
        column,
        line,
        message:
          "a map's keys are its slugs, so a key can't be empty. Name this one, eg \"hello-world\"",
      },
    ]);
  });
});
