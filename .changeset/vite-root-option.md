---
"tomekit": minor
---

`tomekit({ root })` reads the config and content from a folder other than Vite's root and writes `.tomekit` there, `cached()`'s results included, eg `tomekit({ root: ".." })` in Nuxt, whose Vite root is `app/`. `config` is relative to `root`.
