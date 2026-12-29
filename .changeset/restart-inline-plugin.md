---
"tomekit": patch
---

Restarting a dev server created with `createServer({ plugins: [tomekit()] })` now keeps watching content. Before, folders added to the config after the restart were not watched, and the process didn't exit after `server.close()`.
