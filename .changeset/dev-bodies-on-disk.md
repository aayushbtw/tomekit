---
"tomekit": patch
---

The dev server uses much less memory, also when a page only lists documents. It keeps their bodies in a file in `.tomekit/cache/dev` and loads each one when your code first reads it. A document still acts like a plain object, eg when you spread it or write it as JSON.
