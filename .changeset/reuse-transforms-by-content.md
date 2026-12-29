---
"tomekit": patch
---

A cached `transform` that read files with `readFile` or `image` is reused when those files have new times but the same contents, eg after a fresh checkout with `.tomekit/cache` restored, a branch switch and back, or a `touch`. Before, every such entry ran again. Building 1,000 posts that each highlight a snippet, after a fresh checkout, runs no transform instead of 1,000.
