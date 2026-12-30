---
"tomekit": minor
---

**Breaking:** a collection can't be named `Date`, `Infinity`, `JSON`, `Map`, `NaN`, `Object`, `RegExp`, `Set`, `URL`, `globalThis` or `undefined`, since the generated module uses these globals. The build now fails and suggests a new name. Before, these names could crash the app on import or give wrong values.
