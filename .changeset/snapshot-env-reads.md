---
"tomekit": patch
---

`vite build`, `tomekit build` and `tomekit/register` now replay the last build when only an environment variable that nothing reads changed, eg one your terminal or CI sets on every run. A change to a variable your config, a package it imports, or a transform reads still rebuilds, and so does a change to `NODE_ENV` or to any variable that starts with `VITE_`.
