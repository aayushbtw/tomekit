---
"tomekit": minor
---

`unique` in the config names metadata fields whose values no two documents in a collection may share, eg `unique: { posts: ["permalink"] }`. Each later document that repeats a string or number fails the build, pointing at its file and line, and dev leaves it out. Paths follow the same rules as `references`, and TypeScript accepts only paths to strings or numbers.
