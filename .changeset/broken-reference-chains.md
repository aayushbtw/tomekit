---
"tomekit": patch
---

Builds and dev updates no longer slow down sharply when one broken reference breaks a long chain of others, eg deleting the last post when every post names the next one. The time now grows with the number of documents instead of with its square. Checking many broken references into a large collection is faster too. Errors, their order and the documents left out are the same as before.
