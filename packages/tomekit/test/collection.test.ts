import { truncate, utimes } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { loadCollection } from "../src/collection";
import type { EntryCache, FileHashes } from "../src/collection";
import { directory } from "../src/directory";
import {
  MissingFileError,
  MissingImageError,
  MissingModuleError,
  TransformResultError,
  UnknownTransformFieldError,
  UnserializableValueError,
  UnsupportedImageError,
} from "../src/errors";
import { defineCollection } from "../src/index";
import type { CollectionConfig, Entry, Loader, LoadResult } from "../src/index";
import { fileModule } from "../src/module";
import { LOCATE } from "../src/parse";
import type { LocatedEntry } from "../src/parse";
import { createProject, jpeg, outputs, png, pngWithPixels } from "./project";

const ROOT = "/project";

const FILE = { path: "content/posts/hello.md" };

function loader(
  entries: readonly Entry[],
  rest: Omit<LoadResult, "entries"> = {}
): Loader {
  return { load: () => ({ entries, ...rest }) };
}

const schema = z.object({
  tags: z.array(z.string()).default([]),
  title: z.string(),
});

function posts(entries: readonly Entry[]) {
  return defineCollection({ loader: loader(entries), schema });
}

const hello: Entry = {
  body: "Text",
  file: FILE,
  metadata: { title: "Hello" },
  slug: "hello",
};

function messages(errors: readonly Error[]) {
  return errors.map((error) => error.message);
}

/** A JPEG longer than `image()` reads, whose last byte is `last`. */
function longJpeg(last: number) {
  return Uint8Array.from([
    ...jpeg(40, 20),
    ...Array.from({ length: 200_000 }, () => 0),
    last,
  ]);
}

describe(loadCollection, () => {
  it("builds documents in the loader's order, with or without a file", async () => {
    const { documents } = await loadCollection(
      "posts",
      posts([hello, { metadata: { title: "Code" }, slug: "code" }]),
      ROOT
    );

    expect(outputs(documents)).toStrictEqual([
      {
        body: "Text",
        file: FILE,
        metadata: { tags: [], title: "Hello" },
        slug: "hello",
      },
      {
        body: "",
        file: undefined,
        metadata: { tags: [], title: "Code" },
        slug: "code",
      },
    ]);
    expect(documents.map((document) => document.file)).toStrictEqual([
      "content/posts/hello.md",
      undefined,
    ]);
  });

  it("passes the collection name and root to the loader", async () => {
    const seen: unknown[] = [];

    const recorded = defineCollection({
      loader: {
        load: ({ collection, dev, root }) => {
          seen.push({ collection, dev, root });

          return { entries: [] };
        },
      },
      schema,
    });

    await loadCollection("posts", recorded, ROOT);

    expect(seen).toStrictEqual([
      { collection: "posts", dev: false, root: ROOT },
    ]);
  });

  it("tells the loader and the transform whether the dev server is running", async () => {
    const seen: boolean[] = [];

    const drafts = defineCollection({
      loader: {
        load: ({ dev }) => {
          seen.push(dev);

          return { entries: [{ metadata: { title: "Draft" }, slug: "draft" }] };
        },
      },
      schema,
      transform: (_source, { dev, skip }) => {
        seen.push(dev);

        return dev ? {} : skip("draft");
      },
    });

    const built = await loadCollection("posts", drafts, ROOT);
    const served = await loadCollection("posts", drafts, ROOT, { dev: true });

    expect(seen).toStrictEqual([false, false, true, true]);
    expect(built.documents).toHaveLength(0);
    expect(served.documents).toHaveLength(1);
  });

  it("passes the loader's warnings and issues on", async () => {
    const { errors, warnings } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([], {
          issues: [
            { column: 3, file: "a.md", line: 2, message: "bad YAML" },
            { message: "no such page", slug: "missing" },
          ],
          warnings: ["posts: the API is slow"],
        }),
        schema,
      }),
      ROOT
    );

    expect(warnings).toStrictEqual(["posts: the API is slow"]);
    expect(messages(errors)).toStrictEqual([
      "a.md:2:3: bad YAML",
      'posts.get("missing"): no such page',
    ]);
  });

  it("fails the collection when the loader throws or returns something else", async () => {
    const thrown = await loadCollection(
      "posts",
      defineCollection({
        loader: {
          load: () => {
            throw new Error("API is down");
          },
        },
        schema,
      }),
      ROOT
    );

    const array = await loadCollection(
      "posts",
      defineCollection({
        // @ts-expect-error a JavaScript config can return an array, so the check that runs is the one at build time
        loader: { load: () => [] },
        schema,
      }),
      ROOT
    );

    expect(messages([...thrown.errors, ...array.errors])).toStrictEqual([
      "posts: the loader failed: API is down",
      "posts: the loader's `load` must return an object with an `entries` array, eg `{ entries: [] }`",
    ]);
  });

  it("names the entry of a schema issue, at its position when it has one", async () => {
    const located: LocatedEntry = {
      [LOCATE]: () => ({ column: 1, line: 2 }),
      file: FILE,
      metadata: { title: 1 },
      slug: "hello",
    };

    const { errors } = await loadCollection(
      "posts",
      posts([{ slug: "code" }, located]),
      ROOT
    );

    expect(messages(errors)).toStrictEqual([
      expect.stringMatching(/^posts\.get\("code"\): title: /u),
      expect.stringMatching(/^content\/posts\/hello\.md:2:1: title: /u),
    ]);
  });

  it("names the entry of a schema that throws, and still checks the others", async () => {
    const { documents, errors } = await loadCollection(
      "links",
      defineCollection({
        loader: loader([
          { metadata: { url: "nope" }, slug: "bad" },
          { metadata: { url: 3 }, slug: "number" },
          { metadata: { url: "https://example.com" }, slug: "good" },
        ]),
        schema: z.object({
          url: z.string().transform((url) => new URL(url).href),
        }),
      }),
      ROOT
    );

    expect(documents.map((document) => document.slug)).toStrictEqual(["good"]);
    expect(messages(errors)).toStrictEqual([
      'links.get("bad"): Invalid URL',
      expect.stringMatching(/^links\.get\("number"\): url: /u),
    ]);
  });

  it("names an entry, or its `file`, that is not an object, and still loads the others", async () => {
    const { documents, errors } = await loadCollection(
      "posts",
      posts([
        // @ts-expect-error a loader can return untyped data, so the check that runs is the one at build time
        null,
        // @ts-expect-error a loader can return untyped data, so the check that runs is the one at build time
        { ...hello, file: null, slug: "cms" },
        hello,
      ]),
      ROOT,
      { cache: new Map() }
    );

    expect(documents.map((document) => document.slug)).toStrictEqual(["hello"]);
    expect(messages(errors)).toStrictEqual([
      'posts: entries[0] must be an object with a `slug`, eg `{ slug: "hello" }`, got null',
      'posts.get("cms"): file must be an object with a `path`, eg `{ path: "content/hello.md" }`, got null. Leave `file` out for an entry without one',
    ]);
  });

  it("fails on a slug that is not a non-empty string", async () => {
    const { errors } = await loadCollection(
      "posts",
      posts([
        { slug: "" },
        // @ts-expect-error a JavaScript loader can return any slug, so the check that runs is the one at build time
        { slug: 1 },
      ]),
      ROOT
    );

    expect(messages(errors)).toStrictEqual([
      'posts: slug must be a non-empty string, got ""',
      "posts: slug must be a non-empty string, got 1",
    ]);
  });

  it("fails on a slug returned twice", async () => {
    const { documents, errors } = await loadCollection(
      "posts",
      posts([
        { metadata: { title: "A" }, slug: "same" },
        { metadata: { title: "B" }, slug: "same" },
      ]),
      ROOT
    );

    expect(outputs(documents)).toMatchObject([{ metadata: { title: "A" } }]);
    expect(messages(errors)).toStrictEqual([
      'posts.get("same"): slug "same" is already used by another entry. Return a unique slug from the loader',
    ]);
  });

  it("replaces only the metadata a transform returns", async () => {
    const titleOnly = defineCollection({
      loader: loader([hello]),
      schema,
      transform: ({ metadata }) => ({ metadata: { title: metadata.title } }),
    });

    const { documents } = await loadCollection("posts", titleOnly, ROOT);

    expect(outputs(documents)).toStrictEqual([
      { body: "Text", file: FILE, metadata: { title: "Hello" }, slug: "hello" },
    ]);
    expect(documents[0]?.serialized).toHaveProperty("json");
  });

  it("waits for a transform result with a `then` method", async () => {
    const promise = Promise.resolve({ body: "Later" });
    // oxlint-disable-next-line unicorn/no-thenable -- What the test is about.
    const later = { then: promise.then.bind(promise) };

    const collection = defineCollection({
      loader: loader([hello]),
      schema,
      transform: () => later,
    });

    const { documents, errors } = await loadCollection(
      "posts",
      collection,
      ROOT
    );

    expect(errors).toStrictEqual([]);
    expect(outputs(documents)).toMatchObject([{ body: "Later" }]);
  });

  it("leaves out entries the transform skips", async () => {
    const published = defineCollection({
      loader: loader([
        { metadata: { tags: ["draft"], title: "Draft" }, slug: "draft" },
        { metadata: { title: "Live" }, slug: "live" },
      ]),
      schema,
      transform: ({ metadata }, { skip }) =>
        metadata.tags.includes("draft") ? skip("draft") : {},
    });

    const { documents } = await loadCollection("posts", published, ROOT);

    expect(outputs(documents)).toMatchObject([{ metadata: { title: "Live" } }]);
  });

  it("passes the collection name to the transform", async () => {
    const withUrl = defineCollection({
      loader: loader([hello]),
      schema,
      transform: ({ metadata, slug }, { collection }) => ({
        metadata: { ...metadata, url: `/${collection}/${slug}` },
      }),
    });

    const { documents } = await loadCollection("posts", withUrl, ROOT);

    expect(outputs(documents)).toMatchObject([
      { metadata: { url: "/posts/hello" } },
    ]);
  });

  it("fails when a transform returns a field documents do not have", async () => {
    // Typed loosely, as JavaScript config would be, so the check that runs is the one at build time.
    const extraField: CollectionConfig = {
      loader: loader([hello]),
      schema,
      transform: () => ({ url: "/posts/hello" }),
    };

    const { documents, errors } = await loadCollection(
      "posts",
      extraField,
      ROOT
    );

    expect(documents).toStrictEqual([]);
    expect(errors[0]?.cause).toBeInstanceOf(UnknownTransformFieldError);
    expect(messages(errors)[0]).toBe(
      'content/posts/hello.md: transform returned "url", but it can only return `metadata` and `body`. Put derived values inside `metadata` instead.'
    );
  });

  it("fails when a module body points at a file that does not exist", async () => {
    const { documents, errors } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([hello]),
        schema,
        transform: () => ({ body: fileModule("content/posts/missing.mdx") }),
      }),
      ROOT
    );

    expect(documents).toStrictEqual([]);
    expect(errors[0]?.cause).toStrictEqual(
      new MissingModuleError("content/posts/missing.mdx")
    );
  });

  it("names a missing module by the path the transform passed", async () => {
    const { errors } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([hello]),
        schema,
        transform: () => ({ body: fileModule("/content/missing.mdx") }),
      }),
      ROOT
    );

    expect(errors[0]?.cause).toStrictEqual(
      new MissingModuleError("/content/missing.mdx")
    );
  });

  it("fails when a transform returns something other than an object", async () => {
    const text: CollectionConfig = {
      loader: loader([hello]),
      schema,
      transform: () => "hello",
    };

    const { errors } = await loadCollection("posts", text, ROOT);

    expect(errors[0]?.cause).toBeInstanceOf(TransformResultError);
  });

  it("names the entry and key of a value that cannot be written", async () => {
    class Author {
      name = "Ada";
    }

    const withClass = defineCollection({
      loader: loader([
        hello,
        { metadata: { author: new Author() }, slug: "b" },
      ]),
      schema: z.looseObject({}),
      transform: () => ({ metadata: { list: [new Author()] } }),
    });

    const { errors } = await loadCollection("posts", withClass, ROOT);

    expect(errors.map((error) => error.cause)).toStrictEqual([
      expect.any(UnserializableValueError),
      expect.any(UnserializableValueError),
    ]);
    expect(messages(errors)).toStrictEqual([
      expect.stringMatching(
        /^content\/posts\/hello\.md: cannot write an instance of Author at metadata\.list\[0\] into content/u
      ),
      expect.stringMatching(
        /^posts\.get\("b"\): cannot write an instance of Author at author/u
      ),
    ]);
  });

  it("reruns the transform only for entries that changed", async () => {
    let entries: Entry[] = [
      { metadata: { title: "A" }, slug: "a" },
      { metadata: { title: "B" }, slug: "b" },
    ];

    const transformed: string[] = [];

    const counted = defineCollection({
      loader: { load: () => ({ entries }) },
      schema,
      transform: ({ metadata, slug }) => {
        transformed.push(slug);

        return { metadata: { title: metadata.title } };
      },
    });

    const cache: EntryCache = new Map();

    await loadCollection("posts", counted, ROOT, { cache });
    entries = [
      { metadata: { title: "A" }, slug: "a" },
      { metadata: { title: "B2" }, slug: "b" },
    ];

    const { documents } = await loadCollection("posts", counted, ROOT, {
      cache,
    });

    // Entries load in parallel, so only which ones reran is stable, not their order.
    expect(transformed.toSorted()).toStrictEqual(["a", "b", "b"]);
    expect(outputs(documents)).toMatchObject([
      { metadata: { title: "A" } },
      { metadata: { title: "B2" } },
    ]);
  });

  it("rebuilds an entry the loader changed in place", async () => {
    const metadata = { title: "A" };

    const changing = defineCollection({
      loader: loader([{ metadata, slug: "a" }]),
      schema,
    });

    const cache: EntryCache = new Map();

    await loadCollection("posts", changing, ROOT, { cache });
    metadata.title = "A2";

    const { documents } = await loadCollection("posts", changing, ROOT, {
      cache,
    });

    expect(outputs(documents)).toMatchObject([{ metadata: { title: "A2" } }]);
  });

  it("rebuilds an entry when a field its loader adds to `file` changes", async () => {
    const file = { modified: 1, path: "a.md" };
    const cache: EntryCache = new Map();

    const dated = defineCollection({
      loader: { load: () => ({ entries: [{ file: { ...file }, slug: "a" }] }) },
      schema: z.object({}),
      transform: ({ file: { modified } }) => ({ metadata: { modified } }),
    });

    await loadCollection("posts", dated, ROOT, { cache });
    file.modified = 2;

    const { documents } = await loadCollection("posts", dated, ROOT, { cache });

    expect(outputs(documents)).toMatchObject([
      { file: { modified: 2 }, metadata: { modified: 2 } },
    ]);
  });

  it("drops cached entries the loader no longer returns", async () => {
    let entries: Entry[] = [
      { metadata: { title: "A" }, slug: "a" },
      { metadata: { title: "B" }, slug: "b" },
    ];

    const shrinking = defineCollection({
      loader: { load: () => ({ entries }) },
      schema,
    });

    const cache: EntryCache = new Map();

    await loadCollection("posts", shrinking, ROOT, { cache });
    entries = [{ metadata: { title: "A" }, slug: "a" }];
    await loadCollection("posts", shrinking, ROOT, { cache });

    expect([...cache.keys()]).toStrictEqual(["a"]);
  });

  it("reruns only edited entries after a load with issues, and then drops deleted ones", async () => {
    const a = { metadata: { title: "A" }, slug: "a" };
    const b = { metadata: { title: "B" }, slug: "b" };
    const c = { metadata: { title: "C" }, slug: "c" };
    const edited = { metadata: { title: "B2" }, slug: "b" };
    const issues = [{ message: "the CMS is offline" }];
    const cache: EntryCache = new Map();
    const transformed: string[] = [];

    async function load(result: LoadResult) {
      const { cacheChanged } = await loadCollection(
        "posts",
        defineCollection({
          loader: { load: () => result },
          schema,
          transform: ({ slug }) => {
            transformed.push(slug);

            return {};
          },
        }),
        ROOT,
        { cache }
      );

      return { cacheChanged, transformed: transformed.splice(0).toSorted() };
    }

    await load({ entries: [a, b, c] });

    await expect(load({ entries: [a], issues })).resolves.toStrictEqual({
      cacheChanged: false,
      transformed: [],
    });
    await expect(load({ entries: [a, edited] })).resolves.toStrictEqual({
      cacheChanged: true,
      transformed: ["b"],
    });
    expect([...cache.keys()]).toStrictEqual(["a", "b"]);
  });

  it("leaves out an entry without a file that the loader reported", async () => {
    const { documents, errors } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([{ metadata: { title: "A" }, slug: "a" }], {
          issues: [{ message: "a has no date. Add one", slug: "a" }],
        }),
        schema,
      }),
      ROOT
    );

    expect(documents).toStrictEqual([]);
    expect(messages(errors)).toStrictEqual([
      'posts.get("a"): a has no date. Add one',
    ]);
  });

  it("names the entry of a transform that throws, and keeps what it threw", async () => {
    const thrown = new Error("no heading");

    const failing = defineCollection({
      loader: loader([hello]),
      schema,
      transform: () => {
        throw thrown;
      },
    });

    const { errors } = await loadCollection("posts", failing, ROOT);

    expect(messages(errors)).toStrictEqual([
      "content/posts/hello.md: no heading",
    ]);
    expect(errors[0]?.cause).toBe(thrown);
  });

  it("reads a file for the transform as bytes or as text", async () => {
    const { root } = await createProject({ "snippet.ts": "const a = 1;\n" });

    const { documents } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([hello]),
        schema,
        transform: async (_source, { readFile }) => ({
          body: {
            bytes: new TextDecoder().decode(await readFile("snippet.ts")),
            text: await readFile("snippet.ts", "utf-8"),
          },
        }),
      }),
      root
    );

    expect(outputs(documents)).toMatchObject([
      { body: { bytes: "const a = 1;\n", text: "const a = 1;\n" } },
    ]);
  });

  it("reruns a cached entry's transform when a file it read changes, or one it found missing appears", async () => {
    const { root, write } = await createProject({});
    const cache: EntryCache = new Map();
    let runs = 0;

    const snippets = defineCollection({
      loader: loader([hello]),
      schema,
      transform: async (_source, { readFile }) => {
        runs += 1;

        try {
          return { body: await readFile("snippet.ts", "utf-8") };
        } catch (error) {
          if (error instanceof MissingFileError) {
            return { body: "none" };
          }

          throw error;
        }
      },
    });

    async function build() {
      const { documents } = await loadCollection("posts", snippets, root, {
        cache,
      });

      return { body: outputs(documents), runs };
    }

    const missing = await build();
    const unchanged = await build();
    await write({ "snippet.ts": "a" });
    const appeared = await build();
    await write({ "snippet.ts": "bb" });
    const edited = await build();

    expect([missing, unchanged, appeared, edited]).toMatchObject([
      { body: [{ body: "none" }], runs: 1 },
      { body: [{ body: "none" }], runs: 1 },
      { body: [{ body: "a" }], runs: 2 },
      { body: [{ body: "bb" }], runs: 3 },
    ]);
  });

  it("reuses a result while the files it read hold the same bytes, whatever their times", async () => {
    const { root, write } = await createProject({ "shared.ts": "a" });
    const cache: EntryCache = new Map();
    let runs = 0;

    const sharing = defineCollection({
      loader: loader([{ slug: "one" }, { slug: "two" }]),
      schema: z.object({}),
      transform: async (_source, { readFile }) => {
        runs += 1;

        return { body: await readFile("shared.ts", "utf-8") };
      },
    });

    async function build() {
      const hashes: FileHashes = new Map();

      const { cacheChanged, documents } = await loadCollection(
        "posts",
        sharing,
        root,
        { cache, hashes }
      );

      return {
        bodies: outputs(documents),
        cacheChanged,
        hashed: hashes.size,
        runs,
      };
    }

    await build();
    await utimes(path.join(root, "shared.ts"), 1, 1);
    const touched = await build();
    const unchanged = await build();
    await write({ "shared.ts": "b" });
    const edited = await build();

    expect([touched, unchanged, edited]).toMatchObject([
      { bodies: [{ body: "a" }, { body: "a" }], hashed: 1, runs: 2 },
      { cacheChanged: false, hashed: 0, runs: 2 },
      { bodies: [{ body: "b" }, { body: "b" }], runs: 4 },
    ]);
    // Saved with the new times, so the build after it hashes nothing.
    expect(touched.cacheChanged).toBe(true);
  });

  it("reruns a transform that read two versions of a file, also once the first is back", async () => {
    const { root, write } = await createProject({ "snippet.ts": "a" });
    const cache: EntryCache = new Map();
    let next: string | undefined = "b";

    const changing = defineCollection({
      loader: loader([hello]),
      schema,
      transform: async (_source, { readFile }) => {
        const first = await readFile("snippet.ts", "utf-8");

        if (next !== undefined) {
          await write({ "snippet.ts": next });
          next = undefined;
        }

        return { body: first + (await readFile("snippet.ts", "utf-8")) };
      },
    });

    const mixed = await loadCollection("posts", changing, root, { cache });
    await write({ "snippet.ts": "a" });
    const settled = await loadCollection("posts", changing, root, { cache });

    expect(outputs(mixed.documents)).toMatchObject([{ body: "ab" }]);
    expect(outputs(settled.documents)).toMatchObject([{ body: "aa" }]);
  });

  it("reruns on a change past the start of an image only when the transform read all of it", async () => {
    const { root, write } = await createProject({ "cover.jpg": longJpeg(1) });
    const cache: EntryCache = new Map();
    const runs: string[] = [];

    const covers = defineCollection({
      loader: loader([{ slug: "size" }, { slug: "contents" }]),
      schema: z.object({}),
      transform: async ({ slug }, { image, readFile }) => {
        runs.push(slug);
        const cover = await image("cover.jpg");

        if (slug === "size") {
          return { metadata: { cover } };
        }

        const contents = await readFile("cover.jpg");

        return { metadata: { cover, last: contents.at(-1) } };
      },
    });

    await loadCollection("posts", covers, root, { cache });
    await write({ "cover.jpg": longJpeg(2) });

    const { documents } = await loadCollection("posts", covers, root, {
      cache,
    });

    expect(runs.toSorted()).toStrictEqual(["contents", "contents", "size"]);
    expect(outputs(documents)).toMatchObject([
      { metadata: { cover: { height: 20, width: 40 } } },
      { metadata: { last: 2 } },
    ]);
  });

  it("fails the entry on a file that does not exist, and still reports the read", async () => {
    const { root } = await createProject({});

    const { errors, readFiles } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([hello]),
        schema,
        transform: async (_source, { readFile }) => ({
          body: await readFile("missing.ts", "utf-8"),
        }),
      }),
      root
    );

    expect(errors[0]?.cause).toBeInstanceOf(MissingFileError);
    expect(messages(errors)).toStrictEqual([
      'content/posts/hello.md: readFile("missing.ts") points at a file that does not exist. Pass a path relative to the project root, eg next to `file.path`.',
    ]);
    expect([...readFiles]).toStrictEqual([path.join(root, "missing.ts")]);
  });

  it("reads an image next to the entry's file, or from the root for an entry without one", async () => {
    const { root } = await createProject({
      "content/posts/cover.png": png(1200, 630),
      "logo.jpg": jpeg(40, 20),
    });

    const { documents, readFiles } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([
          { ...hello, metadata: { cover: "./cover.png", title: "Hello" } },
          { metadata: { cover: "logo.jpg", title: "Code" }, slug: "code" },
        ]),
        schema: z.object({ cover: z.string(), title: z.string() }),
        transform: async ({ metadata }, { image }) => ({
          metadata: { cover: await image(metadata.cover) },
        }),
      }),
      root
    );

    expect(outputs(documents)).toMatchObject([
      {
        metadata: {
          cover: {
            format: "png",
            height: 630,
            src: "content/posts/cover.png",
            width: 1200,
          },
        },
      },
      {
        metadata: {
          cover: { format: "jpg", height: 20, src: "logo.jpg", width: 40 },
        },
      },
    ]);
    expect([...readFiles].toSorted()).toStrictEqual([
      path.join(root, "content/posts/cover.png"),
      path.join(root, "logo.jpg"),
    ]);
  });

  it("reads only the start of an image, unless its size depends on more", async () => {
    const { root } = await createProject({
      "huge.jpg": jpeg(8000, 6000),
      "late-exif.png": pngWithPixels(1200, 630, {
        sideways: true,
        textBytes: 200_000,
      }),
    });

    // More than Node.js can read into memory at once.
    await truncate(path.join(root, "huge.jpg"), 3 * 1024 ** 3);

    const { documents, errors } = await loadCollection(
      "posts",
      defineCollection({
        loader: loader([
          { metadata: { cover: "huge.jpg" }, slug: "huge" },
          { metadata: { cover: "late-exif.png" }, slug: "late-exif" },
        ]),
        schema: z.object({ cover: z.string() }),
        transform: async ({ metadata }, { image }) => ({
          metadata: { cover: await image(metadata.cover) },
        }),
      }),
      root
    );

    expect(messages(errors)).toStrictEqual([]);
    expect(outputs(documents)).toMatchObject([
      { metadata: { cover: { height: 6000, width: 8000 } } },
      { metadata: { cover: { height: 1200, width: 630 } } },
    ]);
  });

  it("points a missing or unreadable image at the frontmatter key that names it", async () => {
    const { root } = await createProject({
      "content/posts/broken.md":
        "---\ntitle: Broken\ngallery:\n  - ./notes.txt\n---\n",
      "content/posts/hello.md": "---\ntitle: Hello\ncover: ./cover.png\n---\n",
      "content/posts/notes.txt": "not an image",
    });

    const { errors } = await loadCollection(
      "posts",
      defineCollection({
        loader: directory("content/posts", { files: "*.md" }),
        schema: z.object({
          cover: z.string().optional(),
          gallery: z.array(z.string()).default([]),
          title: z.string(),
        }),
        transform: async ({ metadata }, { image }) => ({
          metadata: {
            images: await Promise.all(
              [metadata.cover ?? [], metadata.gallery].flat().map(image)
            ),
          },
        }),
      }),
      root
    );

    expect(errors.map((error) => error.cause)).toStrictEqual([
      expect.any(UnsupportedImageError),
      expect.any(MissingImageError),
    ]);
    expect(messages(errors)).toStrictEqual([
      `content/posts/broken.md:4:5: image("./notes.txt") points at content/posts/notes.txt, whose size can't be read. Use an AVIF, GIF, JPEG, PNG, SVG or WebP file, and give an SVG a viewBox or a width and height.`,
      `content/posts/hello.md:3:1: image("./cover.png") points at content/posts/cover.png, which does not exist. Pass a path relative to the document's file, eg "./cover.jpg" for an image next to it.`,
    ]);
  });

  it("records the slugs it skipped, with their reasons, and the ones with errors", async () => {
    const mixed = defineCollection({
      loader: loader(
        [
          { metadata: { title: "Live" }, slug: "live" },
          { metadata: { tags: ["draft"], title: "Draft" }, slug: "draft" },
          { metadata: { title: "Hidden" }, slug: "hidden" },
          { metadata: {}, slug: "untitled" },
          { metadata: { title: "Reported" }, slug: "reported" },
        ],
        { issues: [{ message: "bad", slug: "reported" }] }
      ),
      schema,
      transform: ({ metadata, slug }, { skip }) => {
        if (metadata.tags.includes("draft")) {
          return skip("draft");
        }

        return slug === "hidden" ? skip() : {};
      },
    });

    const { broken, skipped } = await loadCollection("posts", mixed, ROOT);

    expect([...broken]).toStrictEqual(["untitled", "reported"]);
    expect([...skipped]).toStrictEqual([
      ["draft", "draft"],
      ["hidden", undefined],
    ]);
  });

  it("records the slug of an entry the loader reported without returning it", async () => {
    const { root } = await createProject({
      "content/authors/ada.md": "---\nname: [Ada\n---\n",
    });

    const reported = await loadCollection(
      "authors",
      defineCollection({
        loader: loader([], { issues: [{ message: "bad", slug: "ada" }] }),
        schema,
      }),
      ROOT
    );

    const unparsed = await loadCollection(
      "authors",
      defineCollection({
        loader: directory("content/authors", {
          slug: (file) => file.replace(".md", "").toUpperCase(),
        }),
        schema,
      }),
      root
    );

    expect([...reported.broken]).toStrictEqual(["ada"]);
    expect([...unparsed.broken]).toStrictEqual(["ADA"]);
  });
});
