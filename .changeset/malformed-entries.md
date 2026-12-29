---
"tomekit": patch
---

An entry that isn't an object, or whose `file` isn't one, eg `null` from an API, is now an error that names the collection and the entry. Before, the whole build failed with `Cannot read properties of null`.
