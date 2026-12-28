---
"tomekit": minor
---

**Breaking:** a collection can't be named `Date`, `Infinity`, `JSON`, `Map`, `NaN`, `Object`, `RegExp`, `Set`, `URL` or `undefined`, since the generated module uses these globals. The build now fails and suggests a new name. Before, `JSON`, `Map` and `Object` always crashed the app on import, and the others did once a document held a matching value, eg a `Date`.
