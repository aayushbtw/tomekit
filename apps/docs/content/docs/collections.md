---
title: Collections
description: Group entries under one schema, from files or any loader.
section: Guide
order: 2
---

A collection is a named set of documents: `posts`, `authors`, `docs`. Everything in it comes from one `loader`, which says where its entries come from, and passes one `schema`, which validates each entry's metadata. The name you give it in `defineConfig` is the name you import it by, `import { posts } from "tomekit/content"`. It uses ASCII letters, digits and `_`, and starts with a letter. It can't be `collections`, a word JavaScript reserves, eg `default`, or a global the generated module uses: `Date`, `Infinity`, `JSON`, `Map`, `NaN`, `Object`, `RegExp`, `Set`, `URL`, `globalThis` or `undefined`.

A document is one validated entry. Every document in every collection has the same four fields, and only their types differ:

- `slug`: its key inside the collection, eg `hello-world`
- `metadata`: the schema's output, eg a file's frontmatter, or whatever `transform` returned
- `body`: the text under the frontmatter, or whatever `transform` returned
- `file`: `{ path }`, or `undefined` when the entry came from no file

So a folder of Markdown and rows from an API are read the same way, and a field from your schema can never clash with a field tomekit sets.

## Loaders

### Files in a directory

`directory()` loads each file in a folder as an entry. A Markdown file's frontmatter becomes the metadata and the rest becomes the body. A YAML or JSON file becomes the metadata whole, and its body is empty. The slug is the metadata's `slug`, or the file's path without the extension.

```ts title="tomekit.config.ts"
import { defineConfig, directory } from "tomekit";
import { z } from "zod";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts", { files: ["**/*.md", "!drafts/**"] }),
      schema: z.strictObject({ title: z.string() }),
    },
  },
});
```

`files` takes one glob or a list, relative to the directory, and defaults to `"**/*.md"`. A pattern that starts with `!` leaves out files the others match, wherever it sits in the list. To leave out a folder, end the pattern with `/**`. `!drafts/**` leaves out everything in `drafts`, but `!drafts` matches only a file named `drafts`. On macOS and Windows, extensions match in any case, so `**/*.md` also loads `notes.MD`.

`directory()` skips dot-named files and folders, and on Node 24.22 or later anything inside a symlinked folder, unless a pattern names them. For example, `.notes/*.md` loads the Markdown files in `.notes`. Nothing else is skipped, so a folder that holds other things, eg the project root, needs its own `!` patterns: `directory(".", { files: ["**/*.md", "!node_modules/**"] })`.

`directory()` reads a file by its extension, in any case:

- Markdown: `.md`, `.markdown`, `.mdx`, or no extension
- YAML or JSON: `.yaml`, `.yml`, `.json`

Any other file that `files` matches is an error, eg `notes.txt`, so leave it out with a `!` pattern. JSON is read as YAML, which JSON is part of, so a key written twice is an error, and errors point at the key's line and column in JSON too.

```ts
directory("content/team", { files: ["**/*.yaml", "**/*.json"] });
```

#### Slugs from the path

`slug` makes the slug of each file whose metadata has no `slug`. It receives the file's path inside the directory, with `/` between folders and the extension kept, and returns a non-empty string. A `slug` in a file's metadata still wins.

```ts
directory("content/docs", {
  // guides/index.md → "guides", 2026-01-01-hello.md → "hello"
  slug: (file) =>
    file
      .replace(/\.md$/u, "")
      .replace(/^\d{4}-\d{2}-\d{2}-/u, "")
      .replace(/\/index$/u, ""),
});
```

A `slug` that returns an empty string is an error on that file, and a slug that two files share fails like any duplicate.

### One data file

`file()` loads the entries in one YAML or JSON file, relative to the project root. The file holds either a list of entries, each with a `slug`, or a map from each slug to its entry. Each entry becomes the metadata whole, its body is empty, and its `file` is the data file.

```yaml title="data/authors.yaml"
ada:
  name: Ada Lovelace
grace:
  name: Grace Hopper
```

```ts title="tomekit.config.ts"
import { defineConfig, file } from "tomekit";

export default defineConfig({
  collections: {
    authors: {
      loader: file("data/authors.yaml"),
      schema: z.strictObject({ name: z.string() }),
    },
  },
});
```

The same collection as a list (use `z.object(...)`, or include `slug: z.string()` when using `z.strictObject(...)`):

```yaml title="data/authors.yaml"
- slug: ada
  name: Ada Lovelace
- slug: grace
  name: Grace Hopper
```

- A list keeps its order. A map keeps the order of its keys, except that keys that are whole numbers, eg `2026`, come first, in numeric order, as in any JavaScript object.
- In a list, `slug` stays in `metadata` if the schema keeps it. In a map, the key is the slug, so an entry with its own `slug` is an error.
- An entry without a slug, an entry that isn't keys and values, or a slug used twice is an error that points at its line. Errors in the schema point at the key inside the entry, in JSON too.
- While the file has any of these errors, `vite build` fails. In dev, a schema error leaves out only its own entry, and any other error above leaves out every entry in the file.
- An empty file, list or map warns that the collection is empty. A missing file is an error.

`single: true` loads the whole file as one entry, for settings that appear once. Its slug is the file's `slug` key, or the file name without the extension:

```ts
site: {
  loader: file("data/site.yaml", { single: true }),
  schema: z.strictObject({ title: z.string() }),
}
// site.get("site").metadata.title
```

### Your own loader

A loader is an object with a `load` function that returns `entries`, or an instance of a class with a `load` method. Use it for content that isn't in files tomekit reads, eg an API or a CMS.

```ts title="tomekit.config.ts"
export default defineConfig({
  collections: {
    authors: {
      loader: {
        load: async () => {
          const response = await fetch("https://cms.example.com/authors");
          const authors: { id: string; name: string }[] = await response.json();

          return {
            entries: authors.map(({ id, name }) => ({
              metadata: { name },
              slug: id,
            })),
          };
        },
      },
      schema: z.strictObject({ name: z.string() }),
    },
  },
});
```

Each entry has a `slug`, and optionally `metadata`, `body` and `file`. `load` receives:

- `collection`: the collection's name
- `root`: the project root, as an absolute path
- `dev`: `true` in the Vite dev server and `tomekit watch`, `false` in a build, `vite build --watch` included
- `watch`: marks files whose changes rerun `load` in dev, `vite build --watch` and `tomekit watch`

Return `issues` for entries that couldn't load and `warnings` for anything else worth saying. The other entries still load. Set an issue's `slug` to the entry's slug, so a [reference](#references) to that entry says it has errors, not that it doesn't exist. An entry that isn't an object, or whose `file` isn't one, eg `null` from an API, is an error on that entry. A `load` that throws fails the whole collection.

### Reloading in dev

Call `watch` with globs, relative to the project root, whose changes rerun `load`. A glob can start in a folder that doesn't exist yet, and creating it reruns `load` too. A change to a dot-named file, or inside a dot-named folder, reruns `load` only when a glob names it, eg `watch("data/**/.notes/*.md")`. Start a pattern with `!` to leave files out. A `!` pattern only applies to the globs from the same call, so a loader that calls `directory(...).load(context)` keeps both sets. `directory()` and `file()` watch their own files and read their path literally, so it can hold glob characters, eg `content/[lang]`. In a glob you pass to `watch`, write a literal `[` as `[[]`, eg `watch("data/[[]lang]/*.json")`. A loader that never calls `watch` reruns only when the config changes.

### Sharing a loader

`defineLoader` keeps a loader's types when it lives outside the config, eg in its own file.

```ts title="loaders/authors.ts"
import { defineLoader } from "tomekit";

export const authors = defineLoader({
  load: () => ({ entries: [{ metadata: { name: "Ada" }, slug: "ada" }] }),
});
```

To combine sources in one collection, call another loader's `load` inside yours and add your entries to its result.

## Schema

`schema` validates each entry's metadata. Use any validator that implements [Standard Schema](https://standardschema.dev), eg Zod, Valibot or ArkType.

```ts
posts: {
  loader: directory("content/posts"),
  schema: z.strictObject({
    date: z.coerce.date(),
    tags: z.array(z.string()).default([]),
    title: z.string(),
  }),
}
```

- The schema's output becomes the document's `metadata`, with its types, so `date` above is a `Date` and `tags` is never missing.
- It must produce an object. A file without frontmatter is validated as `{}`.
- Frontmatter sits between two `---` lines, the first at the top of the file. Spaces and tabs after either `---` are ignored.
- Frontmatter, and a YAML or JSON file `directory()` loads, must be keys and values. A list or a single value is an error.
- An issue points at the key's line and column: `content/posts/hello.md:3:1: title:` and then the validator's message. A missing key points at its deepest parent that exists.
- `directory()` and `file()` read `slug` before the schema runs. It stays in `metadata` only if the schema keeps it.

### Recommended: strict schemas

Use a strict object schema, so a misspelled key fails the build:

```ts
// Zod
schema: z.strictObject({ title: z.string() });

// Valibot
schema: v.strictObject({ title: v.string() });

// ArkType
schema: type({ "+": "reject", title: "string" });
```

## References

`references` names the metadata fields that hold slugs of another collection. It sits next to `collections`, keyed by collection name and then by key path.

```ts title="tomekit.config.ts"
export default defineConfig({
  collections: {
    authors: {
      loader: directory("content/authors"),
      schema: z.strictObject({ name: z.string() }),
    },
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({
        author: z.string(),
        sections: z.array(
          z.strictObject({ author: z.string(), title: z.string() })
        ),
      }),
    },
  },
  references: {
    posts: { author: "authors", "sections.author": "authors" },
  },
});
```

- A path goes through nested objects and arrays, eg `sections.author`. TypeScript accepts only paths to strings or arrays of strings, and names from `collections`.
- A path goes at most 5 levels deep and never into a `Date`, `Map`, `Set`, `RegExp` or `URL`. A key that contains `.` can't be part of a path.
- Every slug must belong to a document that `authors.get()` returns, so a skipped or broken author doesn't count. Otherwise `vite build` fails, pointing at the file and line. Dev leaves the post out and shows the error in the overlay.
- The check runs on documents after `transform`, and only on strings, so a transform can replace a slug with something else.

In the generated types the field holds that collection's slugs, so following it needs no `undefined` check:

```ts
const post = posts.get("hello");

authors.get(post.metadata.author).metadata.name;
```

Inside `transform`, `metadata.author` is still a `string`: the check runs after every transform, since a transform's `skip()` decides which slugs exist.

## Unique fields

`unique` names the metadata fields whose values no two documents in a collection may share, eg a permalink or a numeric ID. It sits next to `collections`, keyed by collection name, and lists key paths.

```ts title="tomekit.config.ts"
export default defineConfig({
  collections: {
    pages: {
      loader: directory("content/pages"),
      schema: z.strictObject({
        aliases: z.array(z.string()).default([]),
        id: z.number(),
        permalink: z.string(),
      }),
    },
  },
  unique: { pages: ["permalink", "id", "aliases"] },
});
```

- Paths follow the same rules as [references](#references). TypeScript accepts only paths to strings, numbers or arrays of them, and names from `collections`.
- In the loader's order, the first document with a value keeps it. Each later document with the same value fails. `vite build` fails, pointing at the file and line: `content/pages/copy.md:2:1: permalink: "/about" is already used by content/pages/about.md. Change one of them`. Dev leaves the later document out of the collection and its slugs, and shows the error in the overlay. A reference to that document fails like a reference to any broken document.
- Only values in different documents clash, so one document can list the same alias twice.
- Each path is checked on its own, so one document's `permalink` never clashes with another's `aliases`.
- The check runs on documents after `transform`, like references, so a skipped or broken document holds no value. Only strings and numbers count, and `"1"` and `1` are different values.
