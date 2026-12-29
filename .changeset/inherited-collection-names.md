---
"tomekit": patch
---

A collection named `constructor`, `toString`, `valueOf` or `hasOwnProperty` now builds. Before, the build failed with `(unique[collection.name] ?? []).map is not a function`. With a collection or metadata field of that name, `references` and `unique` also type-check when they leave it out.
