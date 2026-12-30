# Naming

One word per concept, used everywhere that concept appears: code, generated types, errors, README, and internal names too. Before naming anything new, find its concept here. If none fits, add a row before writing the code. Don't invent generic words (`keys`, `values`, `items`) where a concept already has a name.

| Concept | Word | Where it appears |
| --- | --- | --- |
| The package's domain: what a site is built from, eg Markdown files or entries from an API | **content** | `tomekit/content` import path, `content/` folders, `ContentError`, `BrokenContentError`, "content file" in messages |
| One file on disk, before it is parsed | **file** | `directory()`'s `files` globs (`!` leaves files out), `document.file`, `FileInfo`, `file:line:column` in errors |
| A named set of documents with one loader and one schema | **collection** | `defineCollection`, config `collections: {}`, `CollectionConfig`, `Collection`, `CollectionName`, one export per collection (`posts`), and `collections` for runtime names |
| A collection's key, and the name it is exported under | **name** | `names()`, `CollectionName`, `context.collection` holds one |
| One validated entry: always `slug`, `metadata`, `body`, `file` | **document** | `get(slug)`, `documents()`, `DocumentOf` |
| A document's key inside its collection, set by the loader. `directory()` uses frontmatter `slug`, its `slug` option, or the file path without the extension; `file()` uses each entry's `slug` or map key | **slug** | `document.slug`, `slugs()`, `SlugOf`, `directory({ slug })` |
| An entry's data, validated by the schema. For a file, its frontmatter | **metadata** | `document.metadata`, typed by the collection's `schema` |
| An entry's text, eg a file's after the frontmatter block, or what `transform` made of it | **body** | `document.body` |
| Where a collection's entries come from | **loader** | config `loader`, `Loader`, `load`, `LoadContext.watch`, `directory()`, `file()` (`{ single }`). Internal code never uses the word for anything else (the state class is `ContentBuilder`) |
| A YAML or JSON file whose whole content is metadata with an empty body | **data file** | `directory()` (`.yaml`, `.yml`, `.json`), `file()` |
| One document as a loader returns it, before the schema | **entry** | `Entry`, `LoadResult.entries`, `collections.get("x").get("y")` in errors for an entry without a file |
| Whether content rebuilds on change for development (the Vite dev server or `tomekit watch`), as opposed to a build | **dev** | `LoadContext.dev`, `TransformContext.dev`, `.tomekit/dev/<pid>-<random>/<collection>.<hash>.json` (the documents Node reads in dev, instead of from the module; a folder per plugin instance) |
| What `loadCollection` passes on unchanged for all of a collection's entries: `dev`, `profile`, `readFiles` and `root`. Not a **context**, which a loader or transform receives | **shared** | `SharedByEntries` in `collection.ts` |
| Building content before a Node or Bun process runs, and pointing `tomekit/content` at the result | **register** | `tomekit/register`, `node --import tomekit/register` |
| A document before `transform`: `body` is the raw text, `metadata` the schema's output | **source** | `transform(source)`, `Source<TMetadata>` |
| A reference to a module in a document's body, eg a compiled MDX file, imported on demand. The document holds its path | **module** | `fileModule()`, `valueModule()`, `textModule()`, `FileModule`, `Module<TExports>`, `importModule`, `tomekit/content-modules` |
| A module tomekit writes itself, from a value (`valueModule()`, as its default export) or text (`textModule()`, with an extension the bundler compiles), so a body with no file of its own still loads on demand | **generated module** | `.tomekit/modules/<collection>/<slug>.<hash>.<extension>`, `BuiltDocument.moduleText`, `BuiltDocument.moduleImages` (the images a value module imports), `GENERATED_MODULES`, `InvalidModuleExtensionError` |
| The folder that holds the config, the content and `.tomekit`. Paths in the config and in errors are relative to it | **root** | `tomekit({ root })`, `TOMEKIT_ROOT` for register, `BuilderOptions.root`, `LoadContext.root`; the CLI's is the current folder |
| Building without reading the snapshot or the cache, while still writing both | **force** | `tomekit build --force`, `tomekit watch --force`, `BuilderOptions.force`, as in Vite's `--force` |
| A file a transform reads with `image()`, usually named in the frontmatter, as pages receive it: `{ src, width, height, format }` | **image** | `TransformContext.image`, `ImageInfo`, `MissingImageError`, `UnsupportedImageError`, `image.ts`, `Build.images`, the generated `_image_*` imports |
| Where one build's time went, printed when `TOMEKIT_PROFILE` is set. Split into **stages** (run one after another, add up to the build) and **phases** (steps inside `collections`, summed over entries) | **profile** | `TOMEKIT_PROFILE`, `Profile`, `Build.profile`, the `tomekit` performance measure, `apps/bench` `profile.ts` |
| A metadata field that holds slugs of a collection, checked after every collection loads | **reference** | config `references`, `WithReferences`, `reference.ts`; its paths are a `KeyPath`, which `unique` shares |
| A metadata field whose strings or numbers no two documents in a collection may share, checked after every collection loads | **unique** | config `unique`, `unique.ts` (`checkUnique`), the `unique` profile stage |
| Transform results kept between builds and processes, keyed by each entry's hash, or each file's code for a Vite plugin, and by what the transform's code depends on. Each result keeps the files its transform read with `readFile` or `image` as `FileRead`s, a `FileStat` and a hash of the bytes it got, so one with new contents reruns it | **cache** | `.tomekit/cache/`, `EntryCache`, `FileRead` (`reads`), `FileHashes`, `TransformContext.readFile`, `cache.ts` (`cacheKey`, `codeKey`, `readCache`, `writeCache`), `cached()` and `.tomekit/cache/plugins/` (`cached.ts`, `PluginCache` in `plugin-cache.ts`), "Caching" in the docs |
| A finished build's warnings, images, the files and folders it read and the stats of the files it wrote, so the next build that doesn't rebuild replays it, without importing the config, when nothing it read changed since it started | **snapshot** | `.tomekit/cache/snapshot.json`, `Snapshot`, `Input`, `FileStat` (`outputs`), `EnvReads` and `SnapshotEnv` (the environment variables a build read), `snapshot.ts` (`snapshotKey`, `readSnapshot`, `clearSnapshot`, `snapshotInputs`, `writeSnapshot`), `isReplayable` for a `load` whose build a snapshot can replay, the `snapshot` profile stage |
| HTML made from a Markdown text inside a `transform`, with its headings | **render** | `renderMarkdown()`, `tomekit/markdown`, `RenderedMarkdown`, `MarkdownHeading` (`headings`), `highlight` and the `MarkdownCodeBlock` it receives, `MarkdownRenderError`, `blood/markdown.blood`, `markdown.wasm` |
| A document's body in a file on disk instead of in memory, which a dev server's builder reads by its place in the file, its **offset** and **length** | **stored body** | `StoredBody`, `BodyStore`, `BodiesFile`, `openBodies`, `.tomekit/cache/dev/<pid>-<random>/<random>.txt`, `bodies` and `body` in the dev cache |

## Reading

Methods, like `Map`, each named after what it returns. Each level has the members its concept needs, not a shared generic set.

|  | `collections` | A collection |
| --- | --- | --- |
| List keys | `names()`: collection names, config order | `slugs()`: slugs, loader order |
| One item | `get(name)`: a collection | `get(slug)`: a document |
| Check a key | `has(name)`: narrows to `CollectionName` | `has(slug)`: narrows to `SlugOf` |
| List items | none: combine `names()` and `get()` | `documents()`: documents, loader order |

How each member behaves, including what fails to compile, is in the docs site's `reading.md`.

## Types

One generic per concept. Leaving out the name means any collection.

- `CollectionName`
- `DocumentOf<"posts">`, `DocumentOf`
- `SlugOf<"posts">`, `SlugOf`
- `Source<TMetadata>`: for writing a shared transform

A part of a document is read from `DocumentOf`, eg `DocumentOf<"posts">["metadata"]`, not a separate `MetadataOf`. No per-collection named types (`Posts`), no `Any*` aliases, and no type named `Document`, which shadows the browser's global. For the same reason the image type is `ImageInfo`, not `Image`.

## Rules

- Reading members are methods and return plain arrays, so `.filter` and `.map` work.
- A field that refers to something holds its key: `context.collection` is a name.
