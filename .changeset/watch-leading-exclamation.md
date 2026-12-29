---
"tomekit": patch
---

Editing content now rebuilds in dev when the path passed to `directory()` or `file()` starts with `!`, eg `!posts`. Before, the edit was ignored, and `tomekit build` could miss a new file in a subfolder.
