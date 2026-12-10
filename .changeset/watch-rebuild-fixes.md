---
"tomekit": patch
---

Content rebuilds reliably on change:

- `vite build --watch` rebuilds when content or the config changes, instead of bundling the first build's content every time.
- A change saved while the dev server or `tomekit watch` runs its first build is no longer missed.
- A content folder created after the dev server or `tomekit watch` started is built, instead of staying missing until a restart.
- Saves in quick succession rebuild one after another, so the dev server never ends up serving, reporting or comparing an older build.
- `.tomekit/content-modules.js` lists a module that several documents share once.
