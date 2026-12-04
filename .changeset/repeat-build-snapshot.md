---
"tomekit": patch
---

`vite build`, `tomekit build` and `tomekit/register` skip the build when nothing changed since the last one, without importing `tomekit.config.ts`, so a repeat build of 1,000 files takes milliseconds. This applies when the config imports only packages. A build with errors, a loader other than `directory()`, or a config that imports local files still runs in full every time.
