---
"tomekit": minor
---

`file("data/authors.yaml")` loads a collection from one YAML or JSON file: a list of entries, each with a `slug`, or a map from slug to entry. `{ single: true }` loads the whole file as one entry. Schema errors point at the key's line and column inside the file. `directory()` loads `.yaml`, `.yml` and `.json` files as metadata with an empty body, and its new `slug` option makes slugs from each file's path, eg `guides/index.md` → `guides`.
