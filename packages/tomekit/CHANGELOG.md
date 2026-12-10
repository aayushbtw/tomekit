# tomekit

## 0.11.0

### Minor Changes

- [`0806ce0`](https://github.com/aayushbtw/tomekit/commit/0806ce0ad5e308a831e9d0262821df317912f7ea) - `tomekit build --force` and `tomekit watch --force` rerun every transform without reading `.tomekit/cache`, eg after editing a package linked from your workspace. They still write the cache, so the next build reuses it.

- [`f8fce3e`](https://github.com/aayushbtw/tomekit/commit/f8fce3e8177b3de42487f13c4a99021b89d33a4f) - `file("data/authors.yaml")` loads a collection from one YAML or JSON file: a list of entries, each with a `slug`, or a map from slug to entry. `{ single: true }` loads the whole file as one entry. Schema errors point at the key's line and column inside the file. `directory()` loads `.yaml`, `.yml` and `.json` files as metadata with an empty body, and its new `slug` option makes slugs from each file's path, eg `guides/index.md` → `guides`.

- [`f8fce3e`](https://github.com/aayushbtw/tomekit/commit/f8fce3e8177b3de42487f13c4a99021b89d33a4f) - **Breaking:** `directory()` reports a matched file whose extension it can't read, eg `notes.txt`, as an error instead of loading the file's text as a body. It reads `.md`, `.markdown`, `.mdx`, files without an extension, `.yaml`, `.yml` and `.json`. Leave other files out with a `!` pattern in `files`.

- [`dbe3c30`](https://github.com/aayushbtw/tomekit/commit/dbe3c30954f754054de2dab14f6498f906093a26) - `valueModule(value)` and `textModule(text, extension)` make a body that only the pages rendering it load. tomekit writes the body to its own module in `.tomekit/modules`, and `document.body` is its path, loaded with `importModule` like a `fileModule()` body. Use `valueModule` for long Markdown bodies, eg `valueModule(marked.parse(body))` gives a `Module<{ default: string }>`, and `textModule<MDXModule>(body, "mdx")` for MDX from a CMS or any loader without a file, which your bundler then compiles. A module whose document is removed, renamed or skipped is deleted on the next build.

- [`10534df`](https://github.com/aayushbtw/tomekit/commit/10534dff9385e881a7c8900097f639f99dce8063) - `tomekit/register` reads `TOMEKIT_ROOT`, the folder with your config, content and `.tomekit`, and `TOMEKIT_CONFIG`, the config file relative to that root, eg `TOMEKIT_ROOT=apps/web node --import tomekit/register scripts/search-index.ts` from a monorepo's root.

- [`d51b3ea`](https://github.com/aayushbtw/tomekit/commit/d51b3eaae49163132573d71f256fc41d08bd83b3) - `transform` can call `image()` from its second argument on a path in the frontmatter, eg `cover: ./cover.jpg`. It checks that the file exists and is an AVIF, GIF, JPEG, PNG, SVG or WebP image, reads its `width`, `height` and `format`, and gives `src` as the URL your bundler hashes. A missing or unreadable image fails the entry at the frontmatter key that names it, and replacing the image reruns the transform. An image works the same inside a `valueModule()` body.

- [`c9dbede`](https://github.com/aayushbtw/tomekit/commit/c9dbede56d6a125676ed8a553ab811d98108e0ad) - `transform` can read other files with `readFile` from its second argument, eg a code snippet or an image next to the Markdown file. The transform then reruns when a file it read changes, appears or is deleted: in the cache, on the dev server and `tomekit watch`, and in builds where nothing else changed. A missing file fails the entry with `MissingFileError`.

- [`8feafc5`](https://github.com/aayushbtw/tomekit/commit/8feafc5c72750a25c8e51405979ad344fc25bad7) - `unique` in the config names metadata fields whose values no two documents in a collection may share, eg `unique: { posts: ["permalink"] }`. Each later document that repeats a string or number fails the build, pointing at its file and line, and dev leaves it out. Paths follow the same rules as `references`, and TypeScript accepts only paths to strings or numbers.

- [`7302c83`](https://github.com/aayushbtw/tomekit/commit/7302c839c803e0c7aba307231a138d1be34c0a20) - `tomekit({ root })` reads the config and content from a folder other than Vite's root and writes `.tomekit` there, `cached()`'s results included, eg `tomekit({ root: ".." })` in Nuxt, whose Vite root is `app/`. `config` is relative to `root`.

### Patch Changes

- [`73ac87e`](https://github.com/aayushbtw/tomekit/commit/73ac87ebf376e539e5e7764faaa93f334442abf1) - TypeScript rejects a collection name in `references` that is not in `collections`, also when the same object names a valid collection.

- [`00c4c01`](https://github.com/aayushbtw/tomekit/commit/00c4c01217050ef0f56c1f8ef68cc0f390b6ab27) - `vite build`, `tomekit build` and `tomekit/register` now replay the last build when only an environment variable that nothing reads changed, eg one your terminal or CI sets on every run. A change to a variable your config or a package it imports reads still rebuilds, and so does a change to `NODE_ENV` or to any variable that starts with `VITE_`.

- [`7c7d3ae`](https://github.com/aayushbtw/tomekit/commit/7c7d3aec178296ea333dc876ef0b0f206b45d619) - Content rebuilds reliably on change:

  - `vite build --watch` rebuilds when content or the config changes, instead of bundling the first build's content every time.
  - A change saved while the dev server or `tomekit watch` runs its first build is no longer missed.
  - A content folder created after the dev server or `tomekit watch` started is built, instead of staying missing until a restart.
  - Saves in quick succession rebuild one after another, so the dev server never ends up serving, reporting or comparing an older build.
  - `.tomekit/content-modules.js` lists a module that several documents share once.

## 0.10.0

### Minor Changes

- [#3](https://github.com/aayushbtw/tomekit/pull/3) [`ff3d3d2`](https://github.com/aayushbtw/tomekit/commit/ff3d3d26e27a6e33f4b10212feebec8b0b01e50c) - **Breaking:** a `!` pattern in `directory()`'s `files` leaves out only the files it matches. Before, a `!` pattern that matched a folder also left out everything inside it, so `!drafts` dropped `drafts/a.md` and `!*` dropped every file. Use `!drafts/**` to leave out a folder. A `!` pattern now matches case-sensitively on macOS too, except inside wildcards, so `!Drafts/**` no longer leaves out `drafts/`. On Linux, `!drafts` no longer stops `tomekit watch` and the dev server from watching `drafts/`.

### Patch Changes

- [#3](https://github.com/aayushbtw/tomekit/pull/3) [`ff36d4d`](https://github.com/aayushbtw/tomekit/commit/ff36d4d977a4bb75c9bade819375b593bf07274c) - `directory()` finds files faster when `files` holds a `!` pattern, or any pattern other than `**/*.md`-style extension globs.

- [`2c730ac`](https://github.com/aayushbtw/tomekit/commit/2c730ac4ebc580f7c0bba7fbf6ca794fceadc267) - `vite build`, `tomekit build` and `tomekit/register` skip the build when nothing changed since the last one, without importing `tomekit.config.ts`, so a repeat build of 1,000 files takes milliseconds. This applies when the config imports only packages. A build with errors, a loader other than `directory()`, or a config that imports local files still runs in full every time.

## 0.9.0

### Minor Changes

- Add `cached(plugin)` to `tomekit/vite`. It keeps what a Vite plugin's transform returns for each file in `.tomekit/cache/plugins`, so the next build or dev server reuses unchanged results. Wrapping `@mdx-js/rollup` takes a warm build of 1,000 posts from about 1.05 s to 0.55 s, with identical output.

### Patch Changes

- Build and update content faster. `directory()` lists `**/*.<ext>` files without `fs.glob`, skips file stats in a one-off build, and in dev skips rehashing files that didn't change. A dev update at 1,000 files goes from 66 ms to 48 ms.

## 0.8.1

### Patch Changes

- Ship a guide for coding agents as `tomekit/dist/AGENTS.md`, matching the installed version. Point a project's `AGENTS.md` at `node_modules/tomekit/dist/AGENTS.md` so agents read it before writing tomekit code.

- Fix the dev server failing with `Failed to resolve import "<content folder>" from "tomekit/content"` after a content change, when `tomekit/content` is in the browser bundle.

## 0.8.0

### Minor Changes

- Add the `tomekit` command. `tomekit build` writes `.tomekit/content.js` and its types once and exits 1 on broken content, eg to check content in CI. `tomekit watch` rebuilds them on every change. Both take `--config`.

- Every build now writes the generated module to `.tomekit/content.js`, next to its types. The file imports nothing, and it's replaced whole, so a reader never sees half of it.

  **Breaking:** the plugin's `types` option is removed. Generated files always go to `.tomekit`.

- **Breaking:** `directory()` takes one `files` list of globs instead of `include` and `exclude`. Start a pattern with `!` to leave files out, the same way `watch()` does: `directory("content/posts", { exclude: "drafts/**" })` becomes `directory("content/posts", { files: ["**/*.md", "!drafts/**"] })`. A `!` pattern leaves files out wherever it sits in the list.

- Render MDX, compiled by your bundler, on any server, including Cloudflare Workers. Return `fileModule<MDXModule>(file.path)` as the body in `transform`: the document's `body` becomes the file's path, typed as `Module<MDXModule>`, so it passes through server functions. Render it with `importModule` from the new `tomekit/content-modules`, which lazily imports each body as its own chunk. In dev, an edit that changes only a body no longer reloads the page, so your bundler's hot update keeps component state.

- Messages name an entry the way you import it: `pages.get("about"): …` instead of `collections.get("pages").get("about"): …`. Warnings for an empty folder end with "so the collection is empty".

- Import each collection by its config name: `import { posts } from "tomekit/content"`, then `posts.get("hello-world")`, fully typed like before. A module bundles only the collections it imports. `collections` stays for names known only at runtime, eg a route param.

  **Breaking:** a collection can't be named `collections` or a JavaScript reserved word, eg `default`, since it's exported under its name.

- Set `TOMEKIT_PROFILE=1` to print where each build's time goes: importing the config, each collection's parse, schema, transform and serialize, references, and writing `.tomekit/`. Works with the Vite plugin, `tomekit build`, `tomekit watch` and `tomekit/register`. Each build is also recorded as a `tomekit` performance measure.

- Read collections outside Vite: `node --import tomekit/register script.ts` builds your content, then sends `tomekit/content` to `.tomekit/content.js`, fully typed. It also works for imports of `tomekit/content` in `vite.config.ts`, eg to list pages to prerender, and with `bun --preload tomekit/register`.

- Builds are about 15% faster and output about 8% smaller: each collection is generated as one `JSON.parse`, and plain JSON data is serialized natively.

  **Breaking:** `document.file` is now `{ path }`. `file.name` is gone; use `path.basename(document.file.path)`.

- `transform` results are now cached in `.tomekit/cache`, so a new `vite build`, dev server, `tomekit build` or `tomekit/register` run calls `transform` only for entries that changed. A warm build of 1,000 Markdown files rendered with `marked` is about 30% faster. The cache is thrown away when the config, a file it imports, the lockfile or tomekit changes, so a transform must depend only on its arguments: read anything else in a loader. See the Transform page's Caching section.

### Patch Changes

- Fix `vite dev` failing with "tomekit/content is generated by the tomekit() Vite plugin" when the server renders in Node, eg SvelteKit, React Router or SolidStart. Vite's dev SSR loaded an installed tomekit's stub directly instead of asking the plugin; the plugin now keeps tomekit out of dev SSR externals.

- Dev reloads after a content change are about a third faster and use less memory: the generated module no longer gets a source map.

- Dev reloads after a content change are about twice as fast on macOS. The plugin now watches content with `fs.watch`, since Vite's watcher reports changes there about 100 ms late.

- Frontmatter parses about 8x faster, and tomekit installs with no dependencies: it now reads YAML with a bundled js-yaml instead of `yaml`. YAML syntax errors point at the same place, with different wording.

- `directory()` rereads only the files that changed, so an edit in dev reloads about 3x faster in large folders.

- In dev, a content change now reloads the browser when only server code imports `tomekit/content`, eg from a TanStack Start server function. Before, the page kept showing the old content until you reloaded it.

- Dev and `tomekit watch` no longer watch folders your `!` patterns leave out, or dot folders. On Linux, a collection loaded from the project root with `"!node_modules/**"` no longer watches `node_modules`.

## 0.7.0

### Minor Changes

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - **Breaking:** A missing content directory fails the build instead of warning. The error says to create it or fix the path passed to `directory()`.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - **Breaking:** `collections.get("…")` and `.get("slug")` reject a literal that isn't a known name or slug, so a typo fails to compile. Strings built at runtime still work.

### Patch Changes

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - Issues in an empty frontmatter block (`---` then `---`) point at the right line.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - A folder that can't be loaded says why: it's a file, not a directory (with the `directory(...)` call to use instead), or it can't be read.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - The "no files match" warning says how many other files the folder has. A folder holding only `.gitkeep` counts as empty.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - A reference on a collection with no string fields is a type error with a message.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - A schema that doesn't produce an object is a type error that says so, eg `z.strictObject({ title: z.string() })`.

- [`fb568af`](https://github.com/aayushbtw/tomekit/commit/fb568af0c061beab8cab63f46d68df2e6169f15b) - A `transform` that returns `metadata` that isn't an object fails the build with `TransformMetadataError`.
