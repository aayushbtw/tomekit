---
"tomekit": patch
---

A loader that watches thousands of files one by one, eg by calling `file(path).load(context)` for each, no longer gets much slower with every file. With 1,000 files, an edit in the dev server or `tomekit watch` took seconds and now takes about 0.1. With 3,000, `vite build` took seconds and now takes about 0.3.
