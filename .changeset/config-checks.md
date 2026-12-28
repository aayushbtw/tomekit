---
"tomekit": patch
---

The config check catches more mistakes. A collection named after a global the generated module uses, eg `Map` or `Date`, fails the build with a rename suggestion instead of crashing the app on import. In a JavaScript config, a collection that is `undefined` or has no `schema` is reported by name. A loader can now be a class instance.
