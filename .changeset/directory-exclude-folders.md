---
"tomekit": patch
---

A `!` pattern in `directory()`'s `files` leaves out only the files it matches. Before, a `!` pattern that matched a folder also left out everything inside it, so `!drafts` dropped `drafts/a.md` and `!*` dropped every file. Use `!drafts/**` to leave out a folder. On Linux, `!drafts` no longer stops `tomekit watch` and the dev server from watching `drafts/`.
