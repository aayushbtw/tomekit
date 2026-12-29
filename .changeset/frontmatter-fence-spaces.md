---
"tomekit": patch
---

Frontmatter is read when a `---` line ends with spaces or tabs. Before, the file built as if it had no frontmatter, so `draft: true` was lost and the YAML showed up in the body.
