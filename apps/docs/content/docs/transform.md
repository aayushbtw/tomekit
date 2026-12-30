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
import { renderMarkdown } from "tomekit/markdown";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body, metadata, slug }, { collection }) => ({
        body: renderMarkdown(body).html,
        metadata: { ...metadata, url: `/${collection}/${slug}` },
      }),
    },
  },
});
```

- Put derived values inside `metadata`. `slug` and `file` can't change, and any other top-level field is an error. In `defineCollection` it's a type error; in a transform written inline in `defineConfig`, it only fails the build, so prefer `defineCollection` for a transform that returns new fields.
- Return data only: plain objects, arrays, strings, numbers, booleans, `null`, `Date`, `Map`, `Set`, `URL` and `RegExp`. A function or a class instance fails the build, naming its key path. So does an instance of a class that extends one of these, eg `TZDate`, since its extra fields would be lost. TypeScript doesn't check this, since Markdown ASTs are too deeply recursive to type.
- `body` can also be a file your bundler compiles, eg an MDX file. See [MDX](/mdx).
- `transform` can be `async`.
- Results are cached, so `transform` reruns only for entries that changed. See [Caching](#caching).

The second argument holds:

- `collection`: the collection's name
- `dev`: `true` in the Vite dev server and `tomekit watch`, `false` in a build, `vite build --watch` included
- `image`: reads an image's size and gives its URL, see [Images](#images)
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
- tomekit records each file a transform reads, so the transform reruns when one changes, appears or is deleted. The dev server, `vite build --watch` and `tomekit watch` watch these files, so editing one rebuilds.
- A missing file rejects with `MissingFileError`, which fails the entry. Catch it to fall back, eg to an empty snippet. Creating the file later reruns the transform.
- Any other read error rejects with the error Node threw.

## Images

Pass a path from the frontmatter to `image`. It checks the file, reads its size and format, and gives the URL to load it from.

```md title="content/posts/hello.md"
---
title: Hello
cover: ./cover.jpg
---
```

```ts
posts: {
  loader: directory("content/posts"),
  schema: z.strictObject({ cover: z.string(), title: z.string() }),
  transform: async ({ metadata }, { image }) => ({
    metadata: { ...metadata, cover: await image(metadata.cover) },
  }),
},
// posts.get("hello").metadata.cover
// { src: "/assets/cover-3f2a.jpg", width: 1200, height: 630, format: "jpg" }
```

`image` returns an `ImageInfo`, a type exported from `tomekit`:

- `src`: the URL to load the file from, see [The URL in `src`](#the-url-in-src)
- `width` and `height`: the size as displayed, in pixels. A JPEG that its EXIF orientation turns sideways has them swapped.
- `format`: `"avif"`, `"gif"`, `"jpg"`, `"png"`, `"svg"` or `"webp"`

The path is relative to the folder of the document's file. For an entry without a file, eg from your own loader, it is relative to the project root.

For an image that not every document has, make the field optional in the schema, and call `image` only when it is set:

```ts
schema: z.strictObject({ cover: z.string().optional(), title: z.string() }),
transform: async ({ metadata }, { image }) => ({
  metadata: {
    ...metadata,
    cover:
      metadata.cover === undefined ? undefined : await image(metadata.cover),
  },
}),
```

- A missing file fails the entry with `MissingImageError`.
- A file whose size can't be read fails the entry with `UnsupportedImageError`. So does a file in another format. tomekit reads the format from the file's contents, and the extension must be `.avif`, `.gif`, `.jpeg`, `.jpg`, `.png`, `.svg` or `.webp`, in any case.
- An SVG needs a `viewBox`, or a `width` and a `height`.
- Replacing, creating or deleting the image reruns the transform, the same as a file read with [`readFile`](#reading-other-files).

When the path comes from the frontmatter, both errors point at the key that holds it:

```text title="Terminal"
content/posts/hello.md:3:1: image("./cover.jpg") points at content/posts/cover.jpg, which does not exist. Pass a path relative to the document's file, eg "./cover.jpg" for an image next to it.
```

### The URL in `src`

What `src` holds depends on where the content runs:

- `vite build`: the URL Vite gives the file, eg `/assets/cover-3f2a.jpg`, with your `base` in front. An image smaller than `build.assetsInlineLimit`, 4 KB by default, becomes a `data:` URL, like any asset Vite inlines.
- The dev server: the file's path from the project root, eg `/content/posts/cover.jpg`, which the dev server serves. After you replace the file, the URL gets a `?t=` query, so the browser loads the new one.
- `tomekit/register` and Bun: the file's absolute path.

Frameworks such as TanStack Start and SolidStart don't copy a file into the client build when only server code imports it. So the `tomekit()` plugin copies every image into the client build itself, also the images of collections no page imports. The JavaScript bundle still leaves out a collection nothing imports, with its image imports.

An image can also go in a [`valueModule`](/markdown#lazy-bodies) body, eg `valueModule({ cover: await image(metadata.cover) })`. Its generated module in `.tomekit/modules` imports the image, so `src` holds the same URL as in metadata.

`.tomekit/content.js` and the generated modules import each image, so a tool that reads them must handle image imports. Vite, `tomekit/register` and Bun do. Plain `node` doesn't. See [Register](/register).

### Reading the image yourself

Inside `transform`, `src` is still the file's path from the project root, eg `content/posts/cover.jpg`. Pass it to `readFile` to read the image's bytes, eg to compute a blur placeholder.

A transform can also replace `src`. tomekit then treats the object as plain data and leaves it as written.

tomekit doesn't resize images, convert their format or make placeholders. Use your app's image tool for those, eg `vite-imagetools` or unpic, or compute a placeholder in `transform`. tomekit doesn't touch images in the Markdown body.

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

tomekit keeps each transform's result in `.tomekit/cache`, so the next build, dev server, `tomekit build` or `tomekit/register` run calls `transform` only for entries whose slug, `file`, metadata or body changed, or whose transform read a file with `readFile` or an image with `image` that changed.

A file it read counts as changed when its contents did, not when only its modified time did. So in CI, restore `.tomekit/cache` from the last build before you build, and entries that didn't change since then keep their results, also when the checkout is in another folder.

Every result is thrown away when any of these change:

- `tomekit.config.ts`, or a file it imports
- your lockfile, eg after installing or upgrading a package
- the version of tomekit

A result keeps the text of a [`valueModule`](/markdown#lazy-bodies) or [`textModule`](/mdx#mdx-without-a-file) body, so a module file in `.tomekit/modules` that was deleted or edited is written again without calling `transform`. The next build in a new process writes it, or the next build after `.tomekit/modules` itself is deleted. A dev server, `vite build --watch` or `tomekit watch` that's already running doesn't notice one deleted file.

Dev and builds keep separate results, since `dev` can change what a transform returns. A collection without `transform` isn't cached on disk, since it would save less than reading the cache costs. Without a lockfile, results are kept only in memory, while the dev server, `vite build --watch` or `tomekit watch` runs.

So `transform` must depend only on its arguments, the code it imports, the files it reads with [`readFile`](#reading-other-files) and the images it reads with [`image`](#images). Read anything else, eg a file's last commit date or data from an API, in a [loader](/collections#your-own-loader), which runs on every build, and pass it in as metadata.

### Builds where nothing changed

`vite build`, `tomekit build` and `tomekit/register` go further. When nothing changed since the last of them, they keep `.tomekit` as it is, without importing `tomekit.config.ts` or running any loader, schema or transform. Nothing changed means the same:

- content files and folders
- files a transform read with `readFile`, and images it read with `image`
- `tomekit.config.ts`
- lockfile, and the versions of tomekit and of Node or Bun
- `package.json`, `tsconfig.json` and the files in `.tomekit`
- environment variables that your config or a package it imports reads, plus `NODE_ENV` and any variable that starts with `VITE_`

So code at the top level of your config, eg a `console.log`, doesn't run on such a build. This only applies when your config imports nothing but packages. A config that imports a local file builds in full every time, and so does a build with errors, so its errors show again, or with a loader other than `directory()` or `file()`, since your loader must run on every build. So does a project with a symlink in a content folder, content outside the project folder, a `files` pattern or `file()` path that is absolute or has `..`, or a transform that reads a symlink or a file outside the project folder with `readFile` or `image`. Other files your config, a schema or a transform reads without importing them aren't part of it, eg a `.env` file loaded by `dotenv`, a YAML list of authors, or files read by `readFileSync` or `import.meta.glob` at the top level of your config, so editing one replays the old build. In a transform, read such a file with `readFile`. Elsewhere, load a YAML or JSON file with [`file()`](/collections#one-data-file), or read it in a [loader](/collections#your-own-loader), instead. Nor is an environment variable read before the build started, eg by a package your Vite config already imported, or by native code. The dev server, `vite build --watch` and `tomekit watch` always build in full. Like the cache, this needs a lockfile.

tomekit can't see changes to a package linked from your workspace, since the lockfile stays the same. After editing one that your config imports, eg for a schema or a transform, run `tomekit build --force`, or `tomekit watch --force` for dev results. Either one reruns every transform and writes `.tomekit/cache` again. Deleting `.tomekit` is always safe: the next build writes it again.
