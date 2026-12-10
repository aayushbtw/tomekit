---
"tomekit": minor
---

`valueModule(value)` and `textModule(text, extension)` make a body that only the pages rendering it load. tomekit writes the body to its own module in `.tomekit/modules`, and `document.body` is its path, loaded with `importModule` like a `fileModule()` body. Use `valueModule` for long Markdown bodies, eg `valueModule(marked.parse(body))` gives a `Module<{ default: string }>`, and `textModule<MDXModule>(body, "mdx")` for MDX from a CMS or any loader without a file, which your bundler then compiles. A module whose document is removed, renamed or skipped is deleted on the next build.
