import { describe, expect, it } from "vite-plus/test";

import type { LoadedCollection, LoadedDocument } from "../src/document";
import { LOCATE, parse } from "../src/parse";
import { checkUnique } from "../src/unique";
import type { Unique } from "../src/unique";
import type { ContentFields } from "../src/value";

function page(
  slug: string,
  metadata: ContentFields,
  text?: string
): LoadedDocument {
  const file = `content/pages/${slug}.md`;

  const locate =
    text === undefined
      ? undefined
      : parse({ file: `${slug}.md`, filePath: file, format: "markdown", text })
          .entry?.[LOCATE];

  return {
    file: text === undefined ? undefined : file,
    locate,
    output: { body: "", file: undefined, metadata, slug },
    slug,
  };
}

function check(documents: readonly LoadedDocument[], unique: Unique) {
  const pages: LoadedCollection = { documents, name: "pages" };
  const { errors, leftOut } = checkUnique([pages], unique);

  return {
    leftOut: [...(leftOut.get("pages") ?? [])],
    messages: errors.map((error) => error.message),
  };
}

describe(checkUnique, () => {
  it("fails each later document that repeats a string, at its key, and keeps the first", () => {
    expect(
      check(
        [
          page(
            "about",
            { permalink: "/about" },
            "---\npermalink: /about\n---\n"
          ),
          page(
            "copy",
            { permalink: "/about" },
            "---\npermalink: /about\n---\n"
          ),
          page(
            "again",
            { permalink: "/about" },
            "---\npermalink: /about\n---\n"
          ),
          page(
            "contact",
            { permalink: "/contact" },
            "---\npermalink: /contact\n---\n"
          ),
        ],
        { pages: ["permalink"] }
      )
    ).toStrictEqual({
      leftOut: ["copy", "again"],
      messages: [
        'content/pages/copy.md:2:1: permalink: "/about" is already used by content/pages/about.md. Change one of them',
        'content/pages/again.md:2:1: permalink: "/about" is already used by content/pages/about.md. Change one of them',
      ],
    });
  });

  it("names an entry without a file by its slug, and fails repeated numbers", () => {
    expect(
      check([page("about", { id: 1 }), page("copy", { id: 1 })], {
        pages: ["id"],
      }).messages
    ).toStrictEqual([
      'pages.get("copy"): id: 1 is already used by pages.get("about"). Change one of them',
    ]);
  });

  it("checks values in arrays and nested objects", () => {
    expect(
      check(
        [
          page("about", {
            aliases: ["/a", "/b"],
            seo: { canonical: "/about" },
          }),
          page("copy", { aliases: ["/c", "/b"], seo: { canonical: "/about" } }),
        ],
        { pages: ["aliases", "seo.canonical"] }
      ).messages
    ).toStrictEqual([
      'pages.get("copy"): aliases.1: "/b" is already used by pages.get("about"). Change one of them',
      'pages.get("copy"): seo.canonical: "/about" is already used by pages.get("about"). Change one of them',
    ]);
  });

  it("accepts a value repeated inside one document, and a string that looks like a number", () => {
    expect(
      check(
        [
          page("about", { aliases: ["/a", "/a"], id: 1 }),
          page("contact", { aliases: [], id: "1" }),
        ],
        { pages: ["aliases", "id"] }
      )
    ).toStrictEqual({ leftOut: [], messages: [] });
  });

  it("ignores values that are not strings or numbers, so a transform can replace them", () => {
    expect(
      check(
        [
          page("about", { author: { name: "Ada" }, draft: true }),
          page("copy", { author: { name: "Ada" }, draft: true }),
        ],
        { pages: ["author", "draft"] }
      ).messages
    ).toStrictEqual([]);
  });

  it("lets a document left out hold no value, so it fails no later one", () => {
    expect(
      check(
        [
          page("about", { id: 1, permalink: "/about" }),
          page("copy", { id: 2, permalink: "/about" }),
          page("other", { id: 2, permalink: "/other" }),
        ],
        { pages: ["permalink", "id"] }
      ).leftOut
    ).toStrictEqual(["copy"]);
  });

  it("checks nothing in a collection without unique fields, even one named like a member every object has", () => {
    const documents = [page("about", { id: 1 }), page("copy", { id: 1 })];
    const names = ["constructor", "hasOwnProperty", "toString", "valueOf"];

    expect(
      checkUnique(
        names.map((name) => ({ documents, name })),
        { pages: ["id"] }
      ).errors
    ).toStrictEqual([]);
  });
});
