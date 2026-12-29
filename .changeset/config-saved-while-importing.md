---
"tomekit": patch
---

Saving the config, or a file it imports, while tomekit is still importing it no longer leaves documents from the old config in the dev server, `tomekit watch` and `.tomekit/cache`. Before, they stayed until you changed the config again or ran with `--force`.
