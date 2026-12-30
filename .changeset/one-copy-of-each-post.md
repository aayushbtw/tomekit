---
"tomekit": patch
---

Builds use less memory, and the dev server holds less between edits. Once a document is built, tomekit no longer keeps a second copy of it, eg of its rendered HTML, unless it holds values JSON can't, eg an image. It also saves the transform cache in small pieces instead of as one large string.
