---
"tomekit": patch
---

A reference to an entry its loader reported as broken, eg a file whose YAML doesn't parse, now says that the entry has errors. Before, it said that no document has that slug. For such a file, the slug is the one its path gives, not one in its frontmatter.
