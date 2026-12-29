/* oxlint-disable max-classes-per-file -- one small subclass per built-in */
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import { assertContentValue, isPlainObject } from "../src/value";

// An instance of a class without a name.
const anonymousInstance = new (class {
  name = "Ada";
})();

interface Cyclic {
  self?: Cyclic;
}

describe(isPlainObject, () => {
  it("accepts object literals and objects without a prototype", () => {
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
  });

  it("rejects primitives, arrays and instances of classes", () => {
    for (const value of [
      null,
      undefined,
      "a",
      1,
      [],
      new Date(0),
      anonymousInstance,
    ]) {
      expect(isPlainObject(value)).toBe(false);
    }
  });
});

describe(assertContentValue, () => {
  it("accepts every value tomekit can write", () => {
    const nullPrototype = { __proto__: null, a: 1 };

    expect(() => {
      assertContentValue({
        list: [1, "two", true, null, undefined, Number.NaN],
        map: new Map([["a", new Set([new Date(0)])]]),
        nullPrototype,
        pattern: /a/u,
        url: new URL("https://example.com"),
      });
    }).not.toThrow();
  });

  it("accepts sparse arrays, and checks what they hold", () => {
    const holes: unknown[] = [1];

    holes.length = 3;

    const sparse: unknown[] = [1];

    sparse[2] = () => 1;

    expect(() => {
      assertContentValue(holes);
    }).not.toThrow();
    expect(() => {
      assertContentValue(sparse);
    }).toThrow("cannot write a function at [2] into content");
  });

  it("names the key path of values that cannot become source", () => {
    expect(() => {
      assertContentValue({ a: [{ fn: () => 1 }] });
    }).toThrow("cannot write a function at a[0].fn into content");
    expect(() => {
      assertContentValue(1n);
    }).toThrow("cannot write a bigint into content");
    expect(() => {
      assertContentValue({ "a-b": new URLSearchParams() });
    }).toThrow('cannot write an instance of URLSearchParams at ["a-b"]');
    expect(() => {
      assertContentValue(new Map([["key", Symbol("s")]]));
    }).toThrow("cannot write a symbol at [0][1] into content");
    expect(() => {
      assertContentValue({
        a: anonymousInstance,
      });
    }).toThrow("cannot write an object at a into content");
  });

  it("names the key path of an object that inherits no constructor", () => {
    // What `cookie` returns, so a lookup never finds a key on `Object.prototype`.
    const cookies: unknown = Object.create({ __proto__: null });

    expect(() => {
      assertContentValue({ cookies });
    }).toThrow("cannot write an object at cookies into content");
  });

  it("rejects subclasses of the built-ins, whose extra fields would be lost", () => {
    class ZonedDate extends Date {}

    class Tags extends Array<string> {}

    class Index extends Map<string, number> {}

    class Names extends Set<string> {}

    class Link extends URL {}

    class Pattern extends RegExp {}

    const instances = [
      new ZonedDate(0),
      new Tags("a", "b"),
      new Index([["a", 1]]),
      new Names(["a"]),
      new Link("https://example.com"),
      new Pattern("a", "u"),
    ];

    for (const value of instances) {
      expect(() => {
        assertContentValue({ value });
      }).toThrow(
        `cannot write an instance of ${value.constructor.name} at value`
      );
    }
  });

  it("accepts an array from another realm", () => {
    const list: unknown = runInNewContext("[1, 2]");

    expect(() => {
      assertContentValue(list);
    }).not.toThrow();
  });

  it("names the key path inside nested Maps and Sets", () => {
    expect(() => {
      assertContentValue({
        a: {
          "b-c": new Map<unknown, number>([
            ["x", 1],
            [() => 1, 2],
          ]),
        },
      });
    }).toThrow('cannot write a function at a["b-c"][1][0] into content');
    expect(() => {
      assertContentValue({ tags: new Set(["a", 1n]) });
    }).toThrow("cannot write a bigint at tags[1] into content");
  });

  it("rejects circular references, but not a value used twice", () => {
    const cyclic: Cyclic = {};

    cyclic.self = cyclic;

    const shared = { a: 1 };

    expect(() => {
      assertContentValue(cyclic);
    }).toThrow("cannot write a circular reference at self");
    expect(() => {
      assertContentValue({ first: shared, second: shared });
    }).not.toThrow();
  });
});
