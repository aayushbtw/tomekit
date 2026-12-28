---
"tomekit": patch
---

`directory()` loads every file its `files` patterns match, whatever their order. Some lists of patterns, eg `["*.md/*.md/**", "**/*.md/**"]`, left files out without a warning.
