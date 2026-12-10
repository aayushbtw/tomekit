---
"tomekit": minor
---

**Breaking:** `directory()` reports a matched file whose extension it can't read, eg `notes.txt`, as an error instead of loading the file's text as a body. It reads `.md`, `.markdown`, `.mdx`, files without an extension, `.yaml`, `.yml` and `.json`. Leave other files out with a `!` pattern in `files`.
