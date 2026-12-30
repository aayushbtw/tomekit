# Structure

Paths are relative to `packages/tomekit/src`.

| Layer | Files | Rule |
| --- | --- | --- |
| Public types + config | `index.ts` | Types, `define*` helpers and the error classes. No IO |
| Runtime | `query.ts`, `import-module.ts`, `content.ts`, `content-modules.ts`, `dev-runtime.ts` (inlined only in the dev module) | Ships to users' servers. Keep it tiny |
| Pure core | `errors/` (one class per file), `kind.ts` (type checks without `typeof`, and `messageOf` for a caught error), `value.ts` (`ContentValue` and its checks), `skipped.ts`, `module.ts` (`fileModule`, `valueModule` and `textModule` bodies), `config.ts` (config checks), `parse.ts` (a Markdown or data file into entries), `validate.ts` (an entry through the schema), `document.ts` (a source plus a transform result, and `LoadedDocument` for checks across documents), `image.ts` (`ImageInfo`, an image's size and format from its bytes), `reference.ts` (reference checks), `unique.ts` (unique checks), `serialize.ts`, `generate.ts` (source strings, and the `.tomekit` folder they go in; its write helpers are the one exception to no disk), `profile.ts` | No disk, no Vite, no state. Input in, result out |
| IO | `directory.ts`, `file.ts` (the built-in loaders), `collection.ts`, `cache.ts` (transform cache on disk), `snapshot.ts` (a build's inputs, warnings and the environment variables it read, on disk, replayed when none changed), `plugin-cache.ts` (`PluginCache`, a Vite plugin's transform results on disk), `stored-body.ts` (one body in a file on disk), `body-store.ts` (`BodyStore`, a dev builder's bodies on disk), `dev-documents.ts` (the documents Node reads in dev, and the cleanup of those from stopped processes), `markdown.ts` (`renderMarkdown`, which reads `markdown.wasm` on its first call), `watcher.ts` (`FileWatcher`) | `collection.ts` runs a loader, validates and transforms, and returns `{ documents, errors, warnings }` |
| State | `builder.ts` (`ContentBuilder`) | Owns config, per-collection results and caches, the in-flight build, and which generated modules are on disk (writes and prunes them). Knows nothing about how errors are shown |
| Adapters | `vite.ts` (+ `cached.ts`), `cli.ts` (+ `bin.ts`), `register.ts` (+ `hooks.ts`) | Drive a `ContentBuilder` and report results. No content logic |

- `markdown.wasm` is built from `packages/tomekit/blood` by its `build.sh` and committed. Never edit one without the other.
- New logic goes into the lowest layer that can hold it.
- Split a file when it takes on a second concern, not when it gets long.
- State lives in a class with `#private` fields, not in `let`s inside a closure.
- One explicit `export { ... }` list at the bottom of each file. No `export *` barrels.
- One test file per source module in `packages/tomekit/test/` (`collection.ts` → `collection.test.ts`). Type-level tests go in `<module>.test-d.ts`, which `vpr check` type-checks and Vitest never runs. An oracle goes in `<module>.oracle.test.ts`.
- Tests never rely on a built `dist`: CI runs them without one.
