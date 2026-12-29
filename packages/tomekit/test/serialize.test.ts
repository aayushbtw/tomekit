import { describe, expect, it } from "vite-plus/test";

import { contentModule } from "../src/generate";
import { imageOf } from "../src/image";
import {
  importNameOf,
  listSource,
  serialize,
  serializeDocument,
  sourceOf,
} from "../src/serialize";
import { assertContentValue } from "../src/value";
import type { ContentValue } from "../src/value";
import { png } from "./project";

/** The default export of a module with this text. */
async function load(text: string): Promise<ContentValue> {
  const module: unknown = await import(
    `data:text/javascript,${encodeURIComponent(text)}`
  );

  if (module === null || module === undefined) {
    throw new Error("the serialized module did not load");
  }

  const exported: unknown = Object.getOwnPropertyDescriptor(
    module,
    "default"
  )?.value;

  assertContentValue(exported);

  return exported;
}

async function evaluate(code: string): Promise<ContentValue> {
  return await load(`export default ${code}`);
}

describe(serialize, () => {
  it("round-trips plain data", async () => {
    const value = { list: [1, "two", true, null], nested: { quote: 'a "b"' } };

    await expect(evaluate(sourceOf(serialize(value)))).resolves.toStrictEqual(
      value
    );
  });

  it("keeps dates and undefined", async () => {
    const value = { at: new Date("2026-03-27T00:00:00Z"), missing: undefined };

    await expect(evaluate(sourceOf(serialize(value)))).resolves.toStrictEqual(
      value
    );
  });

  it("keeps numbers JSON cannot represent", async () => {
    const value = [Number.NaN, Infinity, -Infinity, -0];

    await expect(evaluate(sourceOf(serialize(value)))).resolves.toStrictEqual(
      value
    );
  });

  it("keeps maps, sets, URLs and regular expressions", async () => {
    const value = {
      map: new Map<ContentValue, ContentValue>([
        ["a", 1],
        [2, new Set(["b"])],
      ]),
      pattern: /a\/b/giu,
      url: new URL("https://example.com/a?b=c"),
    };

    await expect(evaluate(sourceOf(serialize(value)))).resolves.toStrictEqual(
      value
    );
  });

  it("keeps holes in sparse arrays", async () => {
    const sparse: ContentValue[] = [1];

    sparse[2] = 3;

    const trailing: ContentValue[] = [1];

    trailing.length = 2;

    await expect(evaluate(sourceOf(serialize(sparse)))).resolves.toStrictEqual(
      sparse
    );
    await expect(
      evaluate(sourceOf(serialize(trailing)))
    ).resolves.toStrictEqual(trailing);
  });

  it("keeps a __proto__ key as a key", async () => {
    const value: unknown = JSON.parse('{"__proto__":{"polluted":true}}');

    assertContentValue(value);

    await expect(evaluate(sourceOf(serialize(value)))).resolves.toStrictEqual(
      value
    );
  });

  it("emits plain JSON data through JSON.parse, which loads faster", async () => {
    const value = {
      list: [1, "two", true, null],
      nested: { quote: "a 'b' \\ \"c\"" },
    };

    const source = sourceOf(serialize(value));

    expect(source).toMatch(/^\/\*#__PURE__\*\/JSON\.parse\('/u);
    await expect(evaluate(source)).resolves.toStrictEqual(value);
  });

  it("falls back to a literal when JSON.parse would change the value", () => {
    for (const value of [
      { at: new Date(0) },
      { missing: undefined },
      [-0],
      [Number.NaN],
    ]) {
      expect(serialize(value)).toHaveProperty("source");
    }
  });

  it("emits a list of JSON values as one JSON.parse, and a mixed list item by item", async () => {
    const plain = [{ slug: "a" }, { slug: "b" }];
    const mixed = [{ slug: "a" }, { at: new Date(0) }];
    const plainSource = listSource(plain.map(serialize));
    const mixedSource = listSource(mixed.map(serialize));

    expect(plainSource.match(/JSON\.parse/gu)).toHaveLength(1);
    await expect(evaluate(plainSource)).resolves.toStrictEqual(plain);
    await expect(evaluate(mixedSource)).resolves.toStrictEqual(mixed);
  });

  it("writes an image's src as its import, once per file, and an image whose src a transform replaced as data", () => {
    const cover = imageOf(png(2, 1), "./cover.png", "content/cover.png");
    const value = [{ ...cover }, { ...cover }, { ...cover, src: "/cover.png" }];

    expect(serialize(value)).toStrictEqual({
      images: ["content/cover.png"],
      source: `[{["format"]:"png",["height"]:1,["src"]:${importNameOf("content/cover.png")},["width"]:2},{["format"]:"png",["height"]:1,["src"]:${importNameOf("content/cover.png")},["width"]:2},{["format"]:"png",["height"]:1,["src"]:"/cover.png",["width"]:2}]`,
    });
  });
});

/** The documents a generated `tomekit/content` module serves, given these. */
async function served(documents: readonly ContentValue[]) {
  const code = contentModule([
    { name: "posts", serialized: documents.map(serializeDocument) },
  ]);

  return {
    code,
    documents: await load(`${code}export default posts.documents();`),
  };
}

describe(serializeDocument, () => {
  it("gives back every date where it was, beside values that look like one", async () => {
    const at = new Date("2026-03-27T00:00:00Z");

    const documents = [
      {
        metadata: {
          at,
          again: at,
          events: [{ at: new Date(-1) }, [new Date(8.64e15)]],
          invalid: new Date(Number.NaN),
          iso: "2026-03-27T00:00:00.000Z",
          none: null,
          time: at.getTime(),
        },
        slug: "a",
      },
      { metadata: { at: at.getTime() }, slug: "b" },
      { metadata: Object.fromEntries([["__proto__", at]]), slug: "c" },
      {
        metadata: { map: new Map([[at, [at]]]), set: new Set([at]) },
        slug: "d",
      },
      { metadata: { at }, slug: "e" },
    ];

    const result = await served(documents);

    expect(result.documents).toStrictEqual(documents);
    expect(JSON.stringify(result.documents)).toBe(JSON.stringify(documents));
  });

  it("parses a collection's documents once, however many hold a date", async () => {
    const documents = Array.from({ length: 50 }, (_, index) => ({
      metadata: { at: new Date(index) },
      slug: `post-${index}`,
    }));

    const result = await served(documents);

    expect(result.documents).toStrictEqual(documents);
    // One for the documents, one for where their dates are.
    expect(result.code.match(/JSON\.parse\(/gu)).toHaveLength(2);
    expect(result.code.match(/new Date\(/gu)).toHaveLength(1);
  });
});
