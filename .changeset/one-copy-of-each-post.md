---
"tomekit": patch
---

Builds use less memory, and the dev server holds less between edits. tomekit no longer keeps a second copy of each document, eg its rendered HTML, once the document is built, and it saves the transform cache in small pieces instead of as one large string.
