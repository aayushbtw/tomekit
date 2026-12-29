---
"tomekit": minor
---

**Breaking:** `UnserializableInstanceError` is removed. A class instance in content now throws `UnserializableValueError`, the class it extended, with the same message. Check for that one instead.
