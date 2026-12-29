import { describe, expect, it } from "vite-plus/test";

import type { LoadedDocument } from "../src/document";
import { LOCATE, parse } from "../src/parse";
import { checkReferences } from "../src/reference";
import type { ReferencedCollection, References } from "../src/reference";
import type { ContentFields } from "../src/value";

/** A document from `content/<collection>/<slug>.md`, located through its frontmatter when `text` is given. */
function document(
  collectionName: string,
  slug: string,
  metadata: ContentFields,
  text?: string
): LoadedDocument {
  const file = `content/${collectionName}/${slug}.md`;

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

function collection(
  name: string,
  documents: readonly LoadedDocument[],
  {
    broken = [],
    skipped = [],
  }: {
    broken?: readonly string[];
    skipped?: readonly (readonly [string, string | undefined])[];
  } = {}
): ReferencedCollection {
  return {
    broken: new Set(broken),
    documents,
    name,
    skipped: new Map(skipped),
  };
}

const authors = collection("authors", [
  document("authors", "ada", {}),
  document("authors", "grace", {}),
]);

function check(
  collections: readonly ReferencedCollection[],
  references: References
) {
  const { errors, leftOut } = checkReferences(collections, references);

  return {
    leftOut: Object.fromEntries(
      [...leftOut].map(([name, slugs]) => [name, [...slugs]])
    ),
    messages: errors.map((error) => error.message),
  };
}

describe(checkReferences, () => {
  it("accepts slugs that exist, in arrays, nested objects and optional fields", () => {
    const posts = collection("posts", [
      document("posts", "hello", {
        author: "ada",
        sections: [{ author: "grace" }, { title: "No author" }],
        tags: ["ada", "grace"],
      }),
    ]);

    expect(
      check([authors, posts], {
        posts: {
          author: "authors",
          editor: "authors",
          "sections.author": "authors",
          tags: "authors",
        },
      })
    ).toStrictEqual({
      leftOut: { authors: [], posts: [] },
      messages: [],
    });
  });

  it("points at each slug no document has, and leaves its document out", () => {
    const posts = collection("posts", [
      document(
        "posts",
        "hello",
        { author: "adaa", tags: ["ada", "nope"] },
        "---\nauthor: adaa\ntags:\n  - ada\n  - nope\n---\n"
      ),
    ]);

    expect(
      check([authors, posts], {
        posts: { author: "authors", tags: "authors" },
      })
    ).toStrictEqual({
      leftOut: { authors: [], posts: ["hello"] },
      messages: [
        'content/posts/hello.md:2:1: author: no document in collection "authors" has the slug "adaa". Fix the slug, or add a document with it to "authors"',
        'content/posts/hello.md:5:5: tags.1: no document in collection "authors" has the slug "nope". Fix the slug, or add a document with it to "authors"',
      ],
    });
  });

  it("names an entry without a file by its slug", () => {
    const posts = collection("posts", [
      document("posts", "hello", { author: "adaa" }),
    ]);

    expect(
      check([authors, posts], { posts: { author: "authors" } }).messages
    ).toStrictEqual([
      'posts.get("hello"): author: no document in collection "authors" has the slug "adaa". Fix the slug, or add a document with it to "authors"',
    ]);
  });

  it("says when the slug belongs to a skipped or broken document", () => {
    const people = collection("people", [], {
      broken: ["broken"],
      skipped: [
        ["draft", "draft"],
        ["hidden", undefined],
      ],
    });

    const posts = collection("posts", [
      document("posts", "hello", { authors: ["draft", "hidden", "broken"] }),
    ]);

    expect(
      check([people, posts], { posts: { authors: "people" } }).messages
    ).toStrictEqual([
      'posts.get("hello"): authors.0: "draft" in collection "people" is skipped (draft). Point at a document that is not skipped',
      'posts.get("hello"): authors.1: "hidden" in collection "people" is skipped. Point at a document that is not skipped',
      'posts.get("hello"): authors.2: "broken" in collection "people" has errors, so it is left out. Fix those first',
    ]);
  });

  it("leaves out documents that point at a document left out for its references", () => {
    const people = collection("people", [
      document("people", "ada", { mentor: "nobody" }),
    ]);

    const posts = collection("posts", [
      document("posts", "hello", { author: "ada" }),
    ]);

    expect(
      check([posts, people], {
        people: { mentor: "people" },
        posts: { author: "people" },
      })
    ).toStrictEqual({
      leftOut: { people: ["ada"], posts: ["hello"] },
      messages: [
        'people.get("ada"): mentor: no document in collection "people" has the slug "nobody". Fix the slug, or add a document with it to "people"',
        'posts.get("hello"): author: "ada" in collection "people" has errors, so it is left out. Fix those first',
      ],
    });
  });

  it("reports a document once, for what is broken when a pass reaches it, in document order per pass", () => {
    const posts = collection("posts", [
      document("posts", "third-pass", { next: "second-pass-b" }),
      document("posts", "second-pass-a", { next: "same-pass" }),
      document("posts", "second-pass-b", { next: ["second-pass-c", "gone-a"] }),
      document("posts", "gone-a", { next: "nope" }),
      document("posts", "same-pass", { next: "gone-a" }),
      document("posts", "second-pass-c", { next: "last" }),
      document("posts", "last", { next: "nope" }),
      document("posts", "second-pass-d", { next: "second-pass-a" }),
    ]);

    expect(
      check([posts], { posts: { next: "posts" } }).messages.map((message) =>
        message.replace(/ in collection .*/u, "")
      )
    ).toStrictEqual([
      'posts.get("gone-a"): next: no document',
      'posts.get("same-pass"): next: "gone-a"',
      'posts.get("last"): next: no document',
      'posts.get("second-pass-a"): next: "same-pass"',
      'posts.get("second-pass-b"): next.1: "gone-a"',
      'posts.get("second-pass-c"): next: "last"',
      'posts.get("second-pass-d"): next: "second-pass-a"',
      'posts.get("third-pass"): next: "second-pass-b"',
    ]);
  });

  it("reads each document a fixed number of times, however long the chain that breaks", () => {
    const count = 500;
    let reads = 0;

    const posts = collection(
      "posts",
      Array.from({ length: count }, (_, index) => ({
        ...document("posts", String(index), {
          get next() {
            reads += 1;

            return String(index + 1);
          },
        }),
        get slug() {
          reads += 1;

          return String(index);
        },
      }))
    );

    expect(
      check([posts], { posts: { next: "posts" } }).leftOut.posts
    ).toHaveLength(count);
    expect(reads).toBeLessThan(count * 20);
  });

  it("accepts collections that point at each other, or at themselves", () => {
    const people = collection("people", [
      document("people", "ada", { favorite: "hello", mentor: "grace" }),
      document("people", "grace", { favorite: "hello", mentor: "ada" }),
    ]);

    const posts = collection("posts", [
      document("posts", "hello", { author: "ada" }),
    ]);

    expect(
      check([people, posts], {
        people: { favorite: "posts", mentor: "people" },
        posts: { author: "people" },
      }).messages
    ).toStrictEqual([]);
  });

  it("checks only strings, so a transform can replace a slug with what it points at", () => {
    const posts = collection("posts", [
      document("posts", "hello", {
        author: { name: "Ada" },
        editors: [1, null, { name: "Grace" }],
      }),
    ]);

    expect(
      check([authors, posts], {
        posts: { author: "authors", editors: "authors" },
      }).messages
    ).toStrictEqual([]);
  });
});
