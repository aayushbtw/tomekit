---
title: Transform
description: Parse Markdown once, at build time.
section: Guide
order: 3
---

`transform` runs on each document at build time, after the schema. Do the expensive work here, eg rendering Markdown, so pages only read the result.

## Returning metadata and body

`transform` receives the source, `{ slug, metadata, body, file }`, and returns a new `metadata` and/or `body`. Whatever it leaves out stays as it was, and the types of what it returns become the document's.

```ts title="tomekit.config.ts"
import { marked } from "marked";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body, metadata, slug }, { collection }) => ({
        body: marked.parse(body, { async: false }),
        metadata: { ...metadata, url: `/${collection}/${slug}` },
      }),
    },
  },
});
```

- Put derived values inside `metadata`. `slug` and `file` can't change, and any other top-level field is an error. In `defineCollection` it's a type error; in a transform written inline in `defineConfig`, it only fails the build, so prefer `defineCollection` for a transform that returns new fields.
- Return data only: plain objects, arrays, strings, numbers, booleans, `null`, `Date`, `Map`, `Set`, `URL` and `RegExp`. A function or a class instance fails the build, naming its key path. TypeScript doesn't check this, since Markdown ASTs are too deeply recursive to type.
- `body` can also be a file your bundler compiles, eg an MDX file. See [MDX](/mdx).
- `transform` can be `async`.
- Results are cached, so `transform` reruns only for entries that changed. See [Caching](#caching).

The second argument holds:

- `collection`: the collection's name
- `dev`: whether the Vite dev server is running
- `readFile`: reads another file, see [Reading other files](#reading-other-files)
- `skip`: leaves the document out, see below

## Skipping a document

Return `skip()` to leave a document out of its collection. A reason is optional.

```ts
transform: ({ metadata }, { dev, skip }) =>
  metadata.draft && !dev ? skip("draft") : {},
```

A skipped document isn't in `documents()`, `slugs()` or the generated types. A [reference](/collections#references) to it fails the build.

## Reading other files

Read a file with `readFile`, eg a code snippet next to the Markdown file. It returns the file's bytes as a `Uint8Array`, or a string when you pass `"utf-8"`.

```ts
import path from "node:path";

transform: async ({ file, metadata }, { readFile }) => ({
  metadata: {
    ...metadata,
    snippet: await readFile(
      path.join(path.dirname(file.path), "snippet.ts"),
      "utf-8"
    ),
  },
}),
```

- The path is relative to the project root, like `file.path`. An absolute path works too.
- tomekit records each file a transform reads, so the transform reruns when one changes, appears or is deleted. The dev server and `tomekit watch` watch these files, so editing one rebuilds.
- A missing file rejects with `MissingFileError`, which fails the entry. Catch it to fall back, eg to an empty snippet. Creating the file later reruns the transform.
- Any other read error rejects with the error Node threw.

## Sharing a transform

To use one transform in several collections, write it as a generic function and type its first parameter as `Source`.

```ts
import type { Source, TransformContext } from "tomekit";

function withUrl<TMetadata extends object>(
  { metadata, slug }: Source<TMetadata>,
  { collection }: TransformContext
) {
  return { metadata: { ...metadata, url: `/${collection}/${slug}` } };
}
```

Each collection that uses `withUrl` keeps its own schema's fields, plus `url`.

## Caching

tomekit keeps each transform's result in `.tomekit/cache`, so the next build, dev server, `tomekit build` or `tomekit/register` run calls `transform` only for entries whose slug, file path, metadata or body changed, or whose transform read a file with `readFile` that changed.

Every result is thrown away when any of these change:

- `tomekit.config.ts`, or a file it imports
- your lockfile, eg after installing or upgrading a package
- the version of tomekit

A result keeps the text of a [`valueModule`](/markdown#lazy-bodies) or [`textModule`](/mdx#mdx-without-a-file) body, so a module file in `.tomekit/modules` that was deleted or edited is written again without calling `transform`. The next build in a new process writes it, or the next build after `.tomekit/modules` itself is deleted. A dev server or `tomekit watch` that's already running doesn't notice one deleted file.

Dev and builds keep separate results, since `dev` can change what a transform returns. A collection without `transform` isn't cached on disk, since it would save less than reading the cache costs. Without a lockfile, results are kept only in memory, while the dev server runs.

So `transform` must depend only on its arguments, the code it imports and the files it reads with [`readFile`](#reading-other-files). Read anything else, eg a file's last commit date or data from an API, in a [loader](/collections#your-own-loader), which runs on every build, and pass it in as metadata.

### Builds where nothing changed

`vite build`, `tomekit build` and `tomekit/register` go further. When nothing changed since the last of them, they keep `.tomekit` as it is, without importing `tomekit.config.ts` or running any loader, schema or transform. Nothing changed means the same:

- content files and folders
- files a transform read with `readFile`
- `tomekit.config.ts`
- lockfile, and the versions of tomekit and of Node or Bun
- `package.json`, `tsconfig.json` and the files in `.tomekit`
- environment variables

So code at the top level of your config, eg a `console.log`, doesn't run on such a build. This only applies when your config imports nothing but packages. A config that imports a local file builds in full every time, and so does a build with errors, so its errors show again, or with a loader other than `directory()` or `file()`, since your loader must run on every build. So does a project with a symlink in a content folder, content outside the project folder, a `files` pattern or `file()` path that is absolute or has `..`, or a transform that reads a symlink or a file outside the project folder with `readFile`. Other files your config, a schema or a transform reads without importing them aren't part of it, eg a `.env` file loaded by `dotenv`, a YAML list of authors, or files read by `readFileSync` or `import.meta.glob` at the top level of your config, so editing one replays the old build. In a transform, read such a file with `readFile`. Elsewhere, load a YAML or JSON file with [`file()`](/collections#one-data-file), or read it in a [loader](/collections#your-own-loader), instead. The dev server and `tomekit watch` always build in full. Like the cache, this needs a lockfile.

tomekit can't see changes to a package linked from your workspace, since the lockfile stays the same. After editing one that your config imports, eg for a schema or a transform, run `tomekit build --force`, or `tomekit watch --force` for dev results. Either one reruns every transform and writes `.tomekit/cache` again. Deleting `.tomekit` is always safe: the next build writes it again.
