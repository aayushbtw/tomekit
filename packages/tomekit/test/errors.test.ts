import { describe, expect, it } from "vite-plus/test";

import {
  BrokenContentError,
  ConfigError,
  ConfigLoadError,
  ContentError,
  DuplicateCachedPluginError,
  InvalidConfigError,
  MissingDefaultExportError,
  MissingImageError,
  MissingPluginError,
  PluginError,
  PluginNotReadyError,
  TomekitError,
  TransformError,
  TransformResultError,
  UncacheablePluginError,
  UnknownTransformFieldError,
  UnserializableInstanceError,
  UnserializableValueError,
  UnsupportedImageError,
} from "../src/errors";

describe("errors", () => {
  it("names each error after its class, under a shared base", () => {
    const cases = [
      [new ConfigLoadError("tomekit.config.ts", new Error("x")), ConfigError],
      [new MissingDefaultExportError("tomekit.config.ts"), ConfigError],
      [new InvalidConfigError("tomekit.config.ts", ["a"]), ConfigError],
      [new ContentError({ file: "a.md" }, { message: "x" }), TomekitError],
      [new BrokenContentError([]), TomekitError],
      [new UnserializableValueError("a function", "a"), TransformError],
      [new UnserializableInstanceError("Author", "a"), TransformError],
      [new TransformResultError(), TransformError],
      [new UnknownTransformFieldError("url"), TransformError],
      [
        new MissingImageError("./a.png", "a.png", new Error("x")),
        TransformError,
      ],
      [new UnsupportedImageError("./a.tiff", "a.tiff"), TransformError],
      [new MissingPluginError("tomekit/content"), PluginError],
      [new PluginNotReadyError(), PluginError],
      [new UncacheablePluginError("paths"), PluginError],
      [new DuplicateCachedPluginError("@mdx-js/rollup"), PluginError],
    ] as const;

    for (const [error, category] of cases) {
      expect(error).toBeInstanceOf(category);
      expect(error).toBeInstanceOf(TomekitError);
      expect(error.name).toBe(error.constructor.name);
    }
  });

  it("exports every error class from tomekit", async () => {
    const errors = await import("../src/errors");
    const tomekit = await import("../src/index");

    expect(Object.keys(tomekit)).toStrictEqual(
      expect.arrayContaining(Object.keys(errors))
    );
  });

  it("keeps what caused a config to fail to load", () => {
    const cause = new SyntaxError("Unexpected token");
    const error = new ConfigLoadError("tomekit.config.ts", cause);

    expect(error.message).toBe(
      "tomekit.config.ts failed to load: Unexpected token"
    );
    expect(error.cause).toBe(cause);
    expect(new ConfigLoadError("tomekit.config.ts", "boom").message).toBe(
      "tomekit.config.ts failed to load: boom"
    );
  });

  it("prints a content error with as much location as it has", () => {
    expect(
      new ContentError(
        { file: "a.md" },
        { column: 5, line: 4, message: "tags.1: bad" }
      ).message
    ).toBe("a.md:4:5: tags.1: bad");
    expect(new ContentError({ file: "a.md" }, { message: "bad" }).message).toBe(
      "a.md: bad"
    );
  });

  it("names the collection and slug of an entry without a file", () => {
    expect(
      new ContentError({ collection: "pages", slug: "a" }, { message: "bad" })
        .message
    ).toBe('pages.get("a"): bad');
    expect(
      new ContentError({ collection: "pages" }, { message: "bad" }).message
    ).toBe("pages: bad");
  });

  it("counts files, not errors, in a broken build", () => {
    const error = new BrokenContentError([
      new ContentError({ file: "a.md" }, { line: 2, message: "title: bad" }),
      new ContentError({ file: "a.md" }, { line: 3, message: "date: bad" }),
    ]);

    expect(error.message).toBe(
      "1 content file has errors:\na.md:2: title: bad\na.md:3: date: bad"
    );
    expect(error.errors).toHaveLength(2);
  });

  it("counts entries when some have no file", () => {
    const error = new BrokenContentError([
      new ContentError({ file: "a.md" }, { message: "bad" }),
      new ContentError({ collection: "pages", slug: "a" }, { message: "bad" }),
    ]);

    expect(error.message).toMatch(/^2 entries have errors:\n/u);
  });

  it("counts problems when one is with a whole collection", () => {
    const collection = new ContentError(
      { collection: "posts" },
      { message: "the loader failed: boom" }
    );

    expect(new BrokenContentError([collection]).message).toBe(
      "1 problem in your content:\nposts: the loader failed: boom"
    );
    expect(
      new BrokenContentError([
        collection,
        new ContentError({ file: "a.md" }, { line: 2, message: "title: bad" }),
        new ContentError({ file: "a.md" }, { line: 3, message: "date: bad" }),
      ]).message
    ).toMatch(/^3 problems in your content:\n/u);
  });

  it("says what content can hold, without naming where it came from", () => {
    expect(new UnserializableValueError("a function", "a").message).toBe(
      "cannot write a function at a into content. Use plain objects, arrays, strings, numbers, booleans, null, Dates, Maps, Sets, URLs or RegExps, not subclasses of them."
    );
  });
});
