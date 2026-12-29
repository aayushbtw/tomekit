---
"tomekit": patch
---

A quoted empty key in the map of a `file()` data file, eg `"": { name: Ada }`, is now an error that points at its line, and dev leaves out every entry in that file until it's fixed. Before, the error had no line, and dev kept the other entries.
