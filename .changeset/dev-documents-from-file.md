---
"tomekit": patch
---

The dev server uses much less memory and shows edits sooner when you have many or long documents. Server code that runs in Node now reads them from JSON files in `.tomekit/dev`, so Vite no longer compiles every document as JavaScript. A collection still goes through Vite when one of its documents holds something JSON can't, eg an image from `image()` or a `Map`, or when the code runs outside Vite's own Node process, eg in `workerd`.
