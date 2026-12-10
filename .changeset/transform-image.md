---
"tomekit": minor
---

`transform` can call `image()` from its second argument on a path in the frontmatter, eg `cover: ./cover.jpg`. It checks that the file exists and is an AVIF, GIF, JPEG, PNG, SVG or WebP image, reads its `width`, `height` and `format`, and gives `src` as the URL your bundler hashes. A missing or unreadable image fails the entry at the frontmatter key that names it, and replacing the image reruns the transform. An image works the same inside a `valueModule()` body.
