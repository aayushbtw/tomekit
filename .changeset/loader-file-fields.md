---
"tomekit": patch
---

A document is rebuilt when any field its loader sets on `file` changes, eg a modified date. Before, only a change to `file.path` counted, so the old value was kept.
