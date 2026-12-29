---
"tomekit": minor
---

**Breaking:** An instance of a class that extends `Date`, `Map`, `Set`, `URL`, `RegExp` or an array, eg `TZDate`, now fails the build with its key path. Before, it was written as the built-in, and its extra fields, eg the time zone, were lost. Return the built-in itself, eg `new Date(date.getTime())`, and put what else you need in its own field.
