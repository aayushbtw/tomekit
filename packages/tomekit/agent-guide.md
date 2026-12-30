# tomekit

tomekit gives a Vite app fully typed content collections for Markdown and MDX. It parses and validates content while Vite builds, and serves it as a generated module, so nothing parses Markdown at runtime.

This guide matches the installed version. Prefer it over what you remember: tomekit is new, and examples from elsewhere may be outdated. For an API it doesn't cover, read the TSDoc and `@example`s in the `*.d.mts` files next to this one.

## Setup

Each step is required.

1. Install `tomekit`. For schemas, use the [Standard Schema](https://standardschema.dev) validator already in `package.json` (`zod`, `valibot`, `arktype`); install `zod` only if there is none.
2. Add the plugin to `vite.config.ts`, before framework plugins: `plugins: [tomekit(), reactRouter()]`, with `import { tomekit } from "tomekit/vite"`.
3. Point `tomekit/content*` at the generated types in `tsconfig.json`, and add `.tomekit` to `.gitignore`:

   ```json
   {
     "compilerOptions": {
       "paths": { "tomekit/content*": ["./.tomekit/content*"] }
     }
   }
   ```

4. Define collections in `tomekit.config.ts` at the project root:

   ```ts
   import { defineConfig, directory } from "tomekit";
   import { z } from "zod";

   export default defineConfig({
     collections: {
       posts: {
         loader: directory("content/posts", {
           files: ["**/*.md", "!drafts/**"],
         }),
         schema: z.strictObject({ date: z.coerce.date(), title: z.string() }),
       },
     },
   });
   ```

5. If `AGENTS.md` at the project root doesn't point to this file, add this line to it, so later sessions read this guide:

   ```md
   ## tomekit

   This project uses tomekit for content. Before writing code that touches `tomekit.config.ts` or imports from `tomekit`, read `node_modules/tomekit/dist/AGENTS.md` completely, and follow its links when needed.
   ```

Requires Vite 8, TypeScript 7 and Node 24, or later. Frontmatter is YAML; data files are YAML or JSON.

## The model

- A **collection** has one `loader` and one `schema`. Its config name is its export name. It uses ASCII letters, digits and `_`, and starts with a letter. It can't be `collections`, a word JavaScript reserves, eg `default`, or a global the generated module uses, eg `Map` or `Date`.
- A **document** has exactly four fields: `slug`, `metadata` (the schema's output, or what `transform` returned), `body` (the text after the frontmatter, or what `transform` returned) and `file` (`{ path }` relative to the root, or `undefined`).
- `directory()` makes one document per file: Markdown (`.md`, `.markdown`, `.mdx` or no extension) with frontmatter as metadata, or YAML/JSON (`.yaml`, `.yml`, `.json`) as metadata whole with an empty body. Any other matched file is an error. The slug is metadata `slug`, or the path without the extension; `slug: (file) => string` changes the second. `files` defaults to `"**/*.md"`; `!` patterns exclude.
- `file("data/authors.yaml")` loads one YAML/JSON file: a list of entries, each with `slug`, or a map from slug to entry. `{ single: true }` loads the whole file as one entry. Its slug is the file's `slug` key, or the file name without the extension.

## Reading

```ts
import { posts } from "tomekit/content";

posts.documents(); // plain array, loader order
posts.slugs();
posts.get("hello-world"); // the document; a misspelled literal doesn't compile
posts.get(params.slug); // a plain string: the document or undefined
if (posts.has(params.slug)) posts.get(params.slug); // has narrows to a slug
```

- Import collections by name. Use `collections` from `tomekit/content` (`names()`, `get(name)`, `has(name)`) only for a name that is a runtime string: it bundles every collection.
- Reading is synchronous. Handle `undefined` from `get(plainString)` with a 404, never `!`.
- Sort with `documents().toSorted(...)`. There is no sort option.
- Types: `DocumentOf<"posts">`, `SlugOf<"posts">`, `CollectionName` from `tomekit/content`; a part is `DocumentOf<"posts">["metadata"]`. Never write an interface that repeats a schema.

## Rules

- **Read collections on the server only**, and return only what the page renders. A client module that imports `tomekit/content` ships the whole collection to the browser.
  - TanStack Start: `createServerFn(...).handler(() => posts.get(slug))`, called from the route `loader`.
  - React Router: the route module's `loader`.
  - SolidStart: `query(async () => { "use server"; ... })`.
- **Render Markdown in `transform`**, never in a page or request handler. It runs once per document at build time. `renderMarkdown(body, { highlight })` from `tomekit/markdown` returns `{ headings, html }` for GitHub Flavored Markdown, with nothing to install. `highlight` is synchronous and returns the whole code block's HTML. Raw HTML and URLs pass through, so sanitize text you don't trust. For plugins or footnotes, use another renderer.
- **`transform` returns only `metadata` and/or `body`**; what it leaves out stays. Put derived values, eg `url` or `headings`, inside `metadata`.
- **`transform` returns data only**: plain objects, arrays, strings, numbers, booleans, `null`, `Date`, `Map`, `Set`, `URL`, `RegExp`. Functions and class instances fail the build.
- **Frontmatter images go through `image()`**: `transform: async ({ metadata }, { image }) => ({ metadata: { ...metadata, cover: await image(metadata.cover) } })` for `cover: ./cover.jpg`, a path relative to the document's file. It returns `ImageInfo`, `{ src, width, height, format }`, with `src` the URL to render; a missing or unreadable image fails the build. For an optional field, call it only when set. It doesn't resize, convert or make placeholders: use the app's image tool, eg `vite-imagetools`.
- **`transform` must be pure.** Results are cached per entry in `.tomekit/cache`. Read another file, eg a snippet, with the context's `readFile(path, "utf-8")`, where `path` is relative to the root, so editing that file reruns the transform. Fetch anything else, eg an API or git dates, in a loader and pass it in as metadata.
- **No side effects in the config.** When nothing changed, `vite build`, `tomekit build` and `tomekit/register` reuse `.tomekit` without importing it.
- **Drafts: `skip()`**, not a filter at read time. Skipped documents are gone from `documents()`, `slugs()` and the types.
- **Links between collections go in `references`**, so a wrong slug fails the build and following one needs no `undefined` check.
- **Fields that must not repeat go in `unique`**, eg a permalink, so a second document with the same value fails the build.
- **Strict schemas** (`z.strictObject`), so a misspelled frontmatter key fails the build. `z.coerce.date()` for dates.
- **Never edit `.tomekit/`.** It is generated; deleting it is safe.

```ts
import { renderMarkdown } from "tomekit/markdown";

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
        draft: z.boolean().default(false),
        title: z.string(),
      }),
      transform: ({ body, metadata, slug }, { collection, dev, skip }) =>
        metadata.draft && !dev
          ? skip("draft")
          : {
              body: renderMarkdown(body).html,
              metadata: { ...metadata, url: `/${collection}/${slug}` },
            },
    },
  },
  references: { posts: { author: "authors" } }, // key paths may nest: "sections.author"
  unique: { authors: ["name"] }, // key paths to strings or numbers
});

authors.get(posts.get("hello").metadata.author).metadata.name; // no undefined check
```

A transform shared by several collections is a generic function: `function withUrl<TMetadata extends object>({ metadata, slug }: Source<TMetadata>, { collection }: TransformContext)`, both types from `tomekit`.

## Your own loader

For content that isn't in files `directory()` or `file()` reads, eg an API. `watch` takes globs relative to the root that rerun `load` in dev, `vite build --watch` and `tomekit watch`.

```ts
authors: {
  loader: {
    load: async () => {
      const rows: { id: string; name: string }[] = await (await fetch("https://cms.example.com/authors")).json();

      return { entries: rows.map((row) => ({ metadata: { name: row.name }, slug: row.id })) };
    },
  },
  schema: z.strictObject({ name: z.string() }),
},
```

Entries have `slug` and optionally `metadata`, `body`, `file`. Return `issues` for entries that failed; the rest still load. To combine sources, call `directory(...).load(context)` inside `load` and add to its `entries`. `defineLoader` keeps types for a loader in its own file.

## MDX

tomekit reads the frontmatter; Vite compiles the file. Never compile or evaluate MDX at runtime.

```ts
// vite.config.ts
plugins: [
  cached({ enforce: "pre", ...mdx({ remarkPlugins: [remarkFrontmatter] }) }), // @mdx-js/rollup, remark-frontmatter
  tomekit(),
  viteReact({ include: /\.(mdx|js|jsx|ts|tsx)$/ }),
],

// tomekit.config.ts
posts: {
  loader: directory("content/posts", { files: "**/*.mdx" }),
  schema: z.strictObject({ title: z.string() }),
  transform: ({ file }) => ({ body: fileModule<MDXModule>(file.path) }), // body only
},
```

```tsx
import type { MDXModule } from "mdx/types";
import { use } from "react";
import type { Module } from "tomekit";
import { importModule } from "tomekit/content-modules"; // holds no documents, safe in the browser

function Body({ body }: { body: Module<MDXModule> }) {
  const { default: Content } = use(importModule(body)); // wrap in <Suspense>
  return <Content components={{ Chart }} />;
}
```

- `cached` comes from `tomekit/vite` and is optional. It keeps compiled files between builds.
- MDX from a loader with no file, eg a CMS: `body: textModule<MDXModule>(body, "mdx")`. tomekit writes it to `.tomekit/modules`; render it the same way.
- Long or many Markdown bodies: `body: valueModule(html)`, so only the pages that render a body load it. The body is `Module<{ default: T }>`: `const { default: html } = await importModule(post.body)`.

## Outside Vite

`vite.config.ts` and scripts can't see the plugin.

- Node: `node --import tomekit/register scripts/x.ts`. For `vite.config.ts`: `"build": "NODE_OPTIONS='--import tomekit/register' vite build"`.
- Bun: `bun --preload tomekit/register scripts/x.ts`.
- Other tools: run `tomekit build` (or `tomekit watch`) first.

A feed or sitemap doesn't need this: serve it from a route in the app.

## Checking your work

- `vite build` or `tomekit build` fails on broken content, listing every problem as `file:line:column: message`. Fix the file or schema it names.
- Dev keeps serving and leaves broken documents out, showing every error in the overlay, at the first one's location.
- `MissingPluginError`, or "does not provide an export named", means the plugin isn't in `vite.config.ts` or the script runs without `tomekit/register`.
- Types in `.tomekit` update on each build and while the dev server runs.

If still stuck, the docs are Markdown too: https://tomekit.aayush.cv/llms.txt is the page index, and the API index pages it lists link to each export's page. The docs describe the latest version, so prefer this guide and the types where they differ.
