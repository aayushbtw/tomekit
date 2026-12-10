---
"tomekit": patch
---

`transform` can read other files with `readFile` from its second argument, eg a code snippet or an image next to the Markdown file. The transform then reruns when a file it read changes, appears or is deleted: in the cache, on the dev server and `tomekit watch`, and in builds where nothing else changed. A missing file fails the entry with `MissingFileError`.
