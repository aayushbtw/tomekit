import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { configIssues } from "../src/config";
import { defineCollection, directory } from "../src/index";
import type { Loader } from "../src/index";

const collection = defineCollection({
  loader: directory("content"),
  schema: z.object({}),
});

function issues(...names: string[]) {
  return configIssues({
    collections: Object.fromEntries(names.map((name) => [name, collection])),
  });
}

describe(configIssues, () => {
  it("accepts letters, digits and underscores that start with a letter", () => {
    expect(
      issues("posts", "blogPosts", "case_studies", "v2", "index")
    ).toStrictEqual([]);
  });

  it("rejects any other collection name", () => {
    expect(
      issues("2026", "a/b", "a-b", "a b", "a$b", "a.b", "_drafts")
    ).toStrictEqual(
      ["2026", "a/b", "a-b", "a b", "a$b", "a.b", "_drafts"].map(
        (name) =>
          `collection ${JSON.stringify(name)} has an invalid name. Use letters, digits and "_", starting with a letter, eg "blogPosts".`
      )
    );
  });

  it("rejects names each collection can't be exported under", () => {
    expect(issues("default", "class", "collections")).toStrictEqual([
      'collection "default" can\'t be imported under that name, which JavaScript reserves. Rename it, eg "defaultItems".',
      'collection "class" can\'t be imported under that name, which JavaScript reserves. Rename it, eg "classItems".',
      'collection "collections" can\'t be imported under that name, which the list of every collection uses. Rename it, eg "collectionsItems".',
    ]);
  });

  it("rejects names of globals the generated module reads", () => {
    expect(issues("Map", "undefined", "Array")).toStrictEqual([
      'collection "Map" can\'t be imported under that name, which the generated module needs for JavaScript\'s own `Map`. Rename it, eg "MapItems".',
      'collection "undefined" can\'t be imported under that name, which the generated module needs for JavaScript\'s own `undefined`. Rename it, eg "undefinedItems".',
    ]);
  });

  it("accepts a loader that is a class instance", () => {
    class CmsLoader implements Loader {
      readonly #entries = [];

      load() {
        return { entries: this.#entries };
      }
    }

    expect(
      configIssues({
        collections: { posts: { ...collection, loader: new CmsLoader() } },
      })
    ).toStrictEqual([]);
  });

  it("names a collection that is not an object or has no schema, for a JavaScript config", () => {
    const { schema: _schema, ...withoutSchema } = collection;

    expect(
      configIssues({
        collections: {
          // @ts-expect-error a JavaScript config can leave it out
          authors: withoutSchema,
          // @ts-expect-error a JavaScript config can set anything
          posts: undefined,
        },
      })
    ).toStrictEqual([
      'collection "authors" needs a Standard Schema, eg `schema: z.object({ title: z.string() })`.',
      'collection "posts" must be an object with a `loader` and a `schema`, got undefined.',
    ]);
  });

  it("names the loader a collection without one needs", () => {
    const { loader: _loader, ...withoutLoader } = collection;

    expect(
      // @ts-expect-error a JavaScript config, or one from before loaders, can leave it out
      configIssues({ collections: { posts: withoutLoader } })
    ).toStrictEqual([
      'collection "posts" has no loader. Set one, eg `loader: directory("content/posts")`.',
    ]);
  });

  it("accepts references between collections in the config", () => {
    expect(
      configIssues({
        collections: { authors: collection, posts: collection },
        references: {
          authors: { mentor: "authors" },
          posts: { author: "authors", "sections.author": "authors" },
        },
      })
    ).toStrictEqual([]);
  });

  it("names the collection or key path a reference gets wrong", () => {
    expect(
      configIssues({
        collections: { authors: collection, posts: collection },
        references: {
          drafts: { author: "authors" },
          posts: { "": "authors", "a..b": "authors", author: "autors" },
        },
      })
    ).toStrictEqual([
      'references.drafts: there is no collection "drafts". Use one of "authors", "posts".',
      'references.posts[""] is not a key path. Separate keys with ".", eg "sections.author".',
      'references.posts["a..b"] is not a key path. Separate keys with ".", eg "sections.author".',
      'references.posts["author"] must name a collection, got "autors". Use one of "authors", "posts".',
    ]);
  });

  it("rejects references that are not objects, for a JavaScript config", () => {
    expect(
      configIssues({
        collections: { posts: collection },
        // @ts-expect-error a JavaScript config can set anything
        references: "posts",
      })
    ).toStrictEqual([
      'references must be an object keyed by collection name, eg `references: { posts: { author: "authors" } }`.',
    ]);

    expect(
      configIssues({
        collections: { posts: collection },
        // @ts-expect-error a JavaScript config can set anything
        references: { posts: "posts" },
      })
    ).toStrictEqual([
      'references.posts must be an object from key path to collection name, eg `{ author: "authors" }`.',
    ]);

    expect(
      configIssues({
        collections: { posts: collection },
        // @ts-expect-error a JavaScript config can set anything
        references: { posts: { author: 1 } },
      })
    ).toStrictEqual([
      'references.posts["author"] must name a collection, got 1. Use one of "posts".',
    ]);
  });

  it("accepts unique key paths for collections in the config", () => {
    expect(
      configIssues({
        collections: { pages: collection },
        unique: { pages: ["permalink", "links.canonical"] },
      })
    ).toStrictEqual([]);
  });

  it("names the collection or key path unique gets wrong, for a JavaScript config", () => {
    expect(
      configIssues({
        collections: { authors: collection, pages: collection },
        unique: { drafts: ["permalink"], pages: ["", "a..b", "permalink"] },
      })
    ).toStrictEqual([
      'unique.drafts: there is no collection "drafts". Use one of "authors", "pages".',
      'unique.pages[0] is not a key path, got "". Separate keys with ".", eg "links.canonical".',
      'unique.pages[1] is not a key path, got "a..b". Separate keys with ".", eg "links.canonical".',
    ]);

    expect(
      configIssues({
        collections: { pages: collection },
        // @ts-expect-error a JavaScript config can set anything
        unique: { pages: [1] },
      })
    ).toStrictEqual([
      'unique.pages[0] is not a key path, got 1. Separate keys with ".", eg "links.canonical".',
    ]);
  });

  it("rejects unique fields that are not an object of arrays, for a JavaScript config", () => {
    expect(
      configIssues({
        collections: { pages: collection },
        // @ts-expect-error a JavaScript config can set anything
        unique: ["permalink"],
      })
    ).toStrictEqual([
      'unique must be an object keyed by collection name, eg `unique: { posts: ["permalink"] }`.',
    ]);

    expect(
      configIssues({
        collections: { pages: collection },
        // @ts-expect-error a JavaScript config can set anything
        unique: { pages: "permalink" },
      })
    ).toStrictEqual([
      'unique.pages must be an array of key paths, eg `["permalink", "links.canonical"]`.',
    ]);
  });
});
