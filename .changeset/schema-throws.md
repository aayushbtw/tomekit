---
"tomekit": patch
---

A schema that throws, eg from `new URL()` in a Zod `transform`, is now an error on its document. Before, it stopped the whole build without naming the file, and hid the errors in other files.
