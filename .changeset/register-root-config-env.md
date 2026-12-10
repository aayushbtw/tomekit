---
"tomekit": minor
---

`tomekit/register` reads `TOMEKIT_ROOT`, the folder with your config, content and `.tomekit`, and `TOMEKIT_CONFIG`, the config file relative to that root, eg `TOMEKIT_ROOT=apps/web node --import tomekit/register scripts/search-index.ts` from a monorepo's root.
