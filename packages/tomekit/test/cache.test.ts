import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import { codeKey, readCache, writeCache } from "../src/cache";
import type { BuiltDocument, FileRead } from "../src/collection";
import { documentContents } from "../src/document";
import { imageOf } from "../src/image";
import type { ContentFields, ContentValue } from "../src/value";
import { createProject, png } from "./project";

function documentOf(
  metadata: ContentFields,
  reads: FileRead[] = [],
  slug = "one"
): BuiltDocument {
  return {
    ...documentContents({
      body: "Text",
      file: { path: "content/one.md" },
      metadata,
      slug,
    }),
    file: "content/one.md",
    moduleImages: [],
    moduleText: undefined,
    locate: undefined,
    module: undefined,
    reads,
    setsSlug: false,
    slug,
  };
}

describe("writeCache and readCache", () => {
  it("give back every document of a large collection, in order", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");
    const text = "“text” ".repeat(20_000);

    const cache = new Map(
      ["c", "a", "e", "b", "d"].map((slug) => [
        slug,
        { document: documentOf({ text }, [], slug), hash: slug },
      ])
    );

    await writeCache(file, { cache, collection: "posts", key: "k" });

    const read = await readCache(file, {
      collection: "posts",
      key: "k",
      root: project.root,
    });

    expect([...read]).toStrictEqual([...cache]);
  });

  it("write a whole file for a collection without documents", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");

    await writeCache(file, {
      cache: new Map(),
      collection: "posts",
      key: "k",
    });

    expect(JSON.parse(await readFile(file, "utf-8"))).toStrictEqual({
      collection: "posts",
      entries: [],
      key: "k",
    });
  });

  it("give back every value a transform can return", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");
    // A hole at index 1, which JSON alone would read back as `null`.
    const holes: ContentValue[] = [1];
    holes[2] = 3;

    const metadata: ContentFields = {
      // Computed, so it is an own key rather than the prototype.
      ["__proto__"]: { nested: [null, true, "text"] },
      date: new Date(5),
      holes,
      image: { ...imageOf(png(2, 1), "./a.png", "content/a.png") },
      infinity: -Infinity,
      map: new Map<ContentValue, ContentValue>([[1, new Set(["a"])]]),
      nan: Number.NaN,
      negativeZero: -0,
      regexp: /a.b/giu,
      undefined,
      url: new URL("https://example.com/a?b=c"),
    };

    const cache = new Map([
      ["one", { document: documentOf(metadata), hash: "h" }],
    ]);

    await writeCache(file, { cache, collection: "posts", key: "k" });

    const read = await readCache(file, {
      collection: "posts",
      key: "k",
      root: project.root,
    });

    expect(read.get("one")?.document).toStrictEqual(documentOf(metadata));
    // The image's `src` is its import, so a warm build writes the same module as a cold one.
    expect(read.get("one")?.document).toMatchObject({
      serialized: { images: ["content/a.png"] },
    });
  });

  it("give back Dates wherever they are, invalid ones too", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");

    const metadata: ContentFields = {
      // Computed, so it is an own key rather than the prototype.
      ["__proto__"]: { date: new Date(1) },
      date: new Date(5),
      edits: [{ "on 'this' day": new Date(-7) }, new Date(0)],
      invalid: new Date(Number.NaN),
      text: "1970-01-01T00:00:00.005Z",
    };

    const cache = new Map([
      ["one", { document: documentOf(metadata), hash: "h" }],
    ]);

    await writeCache(file, { cache, collection: "posts", key: "k" });

    const read = await readCache(file, {
      collection: "posts",
      key: "k",
      root: project.root,
    });

    expect(read.get("one")?.document).toStrictEqual(documentOf(metadata));
  });

  it.each([
    ["no list", {}],
    ["no time", [{ at: '["metadata"],"date"' }]],
    ["a time that is text", [{ at: '["metadata"],"date"', time: "5" }]],
    ["no key", [{ at: '["metadata"]', time: 5 }]],
    ["keys that are not text", [{ at: '["metadata",0],"date"', time: 5 }]],
    ["code after its keys", [{ at: '["metadata"],"date"],[', time: 5 }]],
    ["a line break in its keys", [{ at: '["metadata"],\n"date"', time: 5 }]],
    ["keys the document lacks", [{ at: '["metadata"],"gone"', time: 5 }]],
    ["inherited keys", [{ at: '["__proto__"],"toString"', time: 5 }]],
  ])("read a file whose Dates have %s as empty", async (_, dates) => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");
    const from = { collection: "posts", key: "k", root: project.root };

    const cache = new Map([
      ["one", { document: documentOf({ date: new Date(5) }), hash: "h" }],
    ]);

    await writeCache(file, { cache, collection: "posts", key: "k" });
    const written = await readFile(file, "utf-8");
    const valid = JSON.stringify([{ at: '["metadata"],"date"', time: 5 }]);

    expect(written).toContain(valid);

    await writeFile(
      file,
      written.replace(valid, () => JSON.stringify(dates))
    );

    await expect(readCache(file, from)).resolves.toStrictEqual(new Map());
  });

  it("give back the files a transform read, with their stats and hash, or as missing", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");

    const reads: FileRead[] = [
      [["snippet.ts", 12, 1.5, 2.25], "h", "whole"],
      [["cover.jpg", 200_000, 1.5, 2.25], "h", "head"],
      [["locked.ts", 12, 1.5, 2.25]],
      [["gone.ts"]],
    ];

    const cache = new Map([
      ["one", { document: documentOf({}, reads), hash: "h" }],
    ]);

    await writeCache(file, { cache, collection: "posts", key: "k" });

    const read = await readCache(file, {
      collection: "posts",
      key: "k",
      root: project.root,
    });

    expect(read.get("one")?.document.reads).toStrictEqual(reads);
  });
});

describe(codeKey, () => {
  it("changes with the Markdown renderer, so its old output isn't reused", async () => {
    const project = await createProject({ "pnpm-lock.yaml": "" });
    const source = path.join(project.root, "src");
    await cp(path.join(import.meta.dirname, "../src"), source, {
      recursive: true,
    });

    const copy = await vi.importActual<typeof import("../src/cache")>(
      path.join(source, "cache.ts")
    );

    const before = await copy.codeKey(project.root);
    await project.write({ "src/markdown.wasm": "rebuilt" });

    expect(before).toBeDefined();
    await expect(copy.codeKey(project.root)).resolves.not.toBe(before);
  });
});
