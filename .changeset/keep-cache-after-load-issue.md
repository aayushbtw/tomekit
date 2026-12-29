---
"tomekit": patch
---

Fixing a syntax error in a `file()` reruns `transform` only for the entries you changed. Before, the error threw away every cached result of the collection, in dev and in builds, so the fix ran every transform again. The same goes for your own loader when it returns `issues` and leaves entries out, eg because an API is offline.
