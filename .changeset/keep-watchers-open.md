---
"tomekit": patch
---

The dev server and `tomekit watch` no longer stop and restart their file watchers on every edit. On macOS, where stopping one gets slower the more are open, an edit among 1,000 posts that each have their own folder and image took seconds. Changes to a content folder made while a build runs or while watchers restart, eg by `git checkout`, are no longer missed.
