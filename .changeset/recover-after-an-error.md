---
"tomekit": patch
---

The dev server and `vite build --watch` recover after an error:

- The page reloads when a fix leaves the content as it was before the error, eg after you delete a broken new file or undo a mistake in the config. Before, the error stayed until you reloaded by hand.
- `vite build --watch` builds again when you fix a document or the config file that was broken from the start. Before, it ignored every edit until you restarted it. A missing content folder, or a broken file that the config imports, still needs a restart.
