---
"tomekit": minor
---

`tomekit build --force` and `tomekit watch --force` rerun every transform without reading `.tomekit/cache`, eg after editing a package linked from your workspace. They still write the cache, so the next build reuses it.
