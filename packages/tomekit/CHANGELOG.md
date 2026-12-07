# tomekit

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
