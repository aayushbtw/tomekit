---
"tomekit": patch
---

A `file()` data file with many broken entries reports its errors much faster. With 10,000 entries that all fail the schema, eg after adding a required field, `tomekit build` takes about 0.3 seconds instead of 9.
