---
"tomekit": patch
---

`image()` in a transform reads only the first 128 KB of a large image, not the whole file, so content with many or large images builds with far less memory. `tomekit build` on 500 posts that share a 5 MB cover peaks at 139 MB instead of 2.5 GB. It still reads the whole file when the start can't prove the size, eg for an SVG over 128 KB, and `vite build` still reads each image once to copy it.
