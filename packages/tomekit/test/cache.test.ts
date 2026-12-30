import { cp } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it, vi } from "vite-plus/test";

import { codeKey, readCache, writeCache } from "../src/cache";
import type { BuiltDocument, FileRead } from "../src/collection";
import { imageOf } from "../src/image";
import { serialize } from "../src/serialize";
import type { ContentValue } from "../src/value";
import { createProject, png } from "./project";

function documentOf(
  output: ContentValue,
  reads: FileRead[] = []
): BuiltDocument {
  return {
    file: undefined,
    moduleImages: [],
    moduleText: undefined,
    locate: undefined,
    module: undefined,
    output,
    reads,
    serialized: serialize(output),
    setsSlug: false,
    slug: "one",
  };
}

describe("writeCache and readCache", () => {
  it("give back every value a transform can return", async () => {
    const project = await createProject({});
    const file = path.join(project.root, "cache.json");
    // A hole at index 1, which JSON alone would read back as `null`.
    const holes: ContentValue[] = [1];
    holes[2] = 3;

    const output: ContentValue = {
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
      ["one", { document: documentOf(output), hash: "h" }],
    ]);

    await writeCache(file, { cache, collection: "posts", key: "k" });

    const read = await readCache(file, {
      collection: "posts",
      key: "k",
      root: project.root,
    });

    expect(read.get("one")?.document).toStrictEqual(documentOf(output));
    // The image's `src` is its import, so a warm build writes the same module as a cold one.
    expect(read.get("one")?.document.serialized).toMatchObject({
      images: ["content/a.png"],
    });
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
      ["one", { document: documentOf("text", reads), hash: "h" }],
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
