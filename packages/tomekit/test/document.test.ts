import { describe, expect, it } from "vite-plus/test";

import { assertTransformResult, buildDocument } from "../src/document";
import {
  MisplacedModuleError,
  TransformMetadataError,
  TransformResultError,
  UnknownTransformFieldError,
  UnserializableValueError,
} from "../src/errors";
import type { Source } from "../src/index";
import { fileModule, textModule, valueModule } from "../src/module";

const source: Source<object> = {
  body: "Text",
  file: { path: "content/a.md" },
  metadata: { title: "A" },
  slug: "a",
};

const at = { collection: "posts", root: "/root" };

describe(assertTransformResult, () => {
  it("accepts an object with metadata, body, both or neither", () => {
    for (const result of [
      {},
      { body: "B" },
      { metadata: {} },
      { body: 1, metadata: { order: 1 } },
    ]) {
      expect(() => {
        assertTransformResult(result);
      }).not.toThrow();
    }
  });

  it("rejects anything but a plain object", () => {
    for (const result of [null, undefined, "text", [], new Map()]) {
      expect(() => {
        assertTransformResult(result);
      }).toThrow(TransformResultError);
    }
  });

  it("rejects metadata that isn't a plain object", () => {
    for (const metadata of [null, "text", 1, [], new Map()]) {
      expect(() => {
        assertTransformResult({ metadata });
      }).toThrow(TransformMetadataError);
    }
  });

  it("names the field documents do not have", () => {
    expect(() => {
      assertTransformResult({ metadata: {}, url: "/a" });
    }).toThrow(new UnknownTransformFieldError("url"));
  });
});

describe(buildDocument, () => {
  it("keeps whatever the result leaves out", () => {
    expect(buildDocument(source, {}, at)).toStrictEqual({
      document: source,
      moduleImages: [],
      moduleText: undefined,
      module: undefined,
    });
  });

  it("replaces metadata and body when the result has them, even as undefined", () => {
    expect(
      buildDocument(source, { body: undefined, metadata: { title: "B" } }, at)
        .document
    ).toStrictEqual({
      body: undefined,
      file: source.file,
      metadata: { title: "B" },
      slug: "a",
    });
  });

  it("names the key path of a value that cannot be written", () => {
    expect(() =>
      buildDocument(source, { metadata: { at: Symbol("x") } }, at)
    ).toThrow(UnserializableValueError);
    expect(() =>
      buildDocument(source, { metadata: { at: Symbol("x") } }, at)
    ).toThrow("cannot write a symbol at metadata.at into content");
  });

  it("writes a module body as its path from the root", () => {
    expect(
      buildDocument(source, { body: fileModule("/root/content/./a.mdx") }, at)
    ).toStrictEqual({
      document: { ...source, body: "content/a.mdx" },
      moduleImages: [],
      moduleText: undefined,
      module: "content/a.mdx",
    });
  });

  it("writes a value module body as the path of a generated module that exports the value", async () => {
    const value = { date: new Date(5), html: "<p>A</p>" };
    const built = buildDocument(source, { body: valueModule(value) }, at);

    expect(built.module).toMatch(
      /^\.tomekit\/modules\/posts\/a\.[\da-f]{12}\.js$/u
    );
    expect(built.document).toStrictEqual({ ...source, body: built.module });

    const exports: unknown = await import(
      /* @vite-ignore */
      `data:text/javascript,${encodeURIComponent(built.moduleText ?? "")}`
    );

    expect(exports).toHaveProperty("default", value);
  });

  it("writes a text module body as a generated file with its extension and the text as it is", () => {
    const built = buildDocument(
      source,
      { body: textModule("# A\n\n<Chart />\n", "mdx") },
      at
    );

    expect(built.module).toMatch(
      /^\.tomekit\/modules\/posts\/a\.[\da-f]{12}\.mdx$/u
    );
    expect(built.moduleText).toBe("# A\n\n<Chart />\n");
  });

  it("gives slugs that differ only in case or in characters a file name can't hold their own files", () => {
    const modules = ["a", "A", "a/b", "a_b", "a:b"].map(
      (slug) =>
        buildDocument({ ...source, slug }, { body: valueModule(1) }, at).module
    );

    expect(new Set(modules.map((module) => module?.toLowerCase())).size).toBe(
      5
    );
    expect(modules.every((module) => module?.split("/").length === 4)).toBe(
      true
    );
  });

  it("names the key path inside a value module that cannot be written", () => {
    expect(() =>
      buildDocument(source, { body: valueModule({ at: Symbol("x") }) }, at)
    ).toThrow("cannot write a symbol at body.at into content");
  });

  it("rejects a module anywhere but the body", () => {
    for (const module of [
      fileModule("content/a.mdx"),
      valueModule("A"),
      textModule("A", "mdx"),
    ]) {
      expect(() =>
        buildDocument(source, { metadata: { intro: module } }, at)
      ).toThrow(new MisplacedModuleError("metadata.intro"));
    }
  });
});
