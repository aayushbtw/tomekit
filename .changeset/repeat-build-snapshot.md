---
"tomekit": patch
---

`vite build`, `tomekit build` and `tomekit/register` skip the build when nothing changed since the last one, without importing `tomekit.config.ts`, so a repeat build of 1,000 files takes milliseconds. A build with errors, or with a loader other than `directory()`, still runs in full every time.
