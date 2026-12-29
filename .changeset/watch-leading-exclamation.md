---
"tomekit": patch
---

Editing content now rebuilds in dev when the path passed to `directory()` or `file()` starts with `!`, eg `!posts`. Before, the edit was ignored.
