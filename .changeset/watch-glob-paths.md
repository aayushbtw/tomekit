---
"tomekit": patch
---

Editing content now rebuilds in dev on Windows, and when the path of the project, or one passed to `directory()` or `file()`, holds glob characters, eg `content/[lang]`. Before, the edit was ignored.
