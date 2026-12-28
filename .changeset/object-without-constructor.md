---
"tomekit": patch
---

An object that inherits no `constructor`, eg what `cookie` parses to, now fails the build with its key path. Before, the error was `Cannot read properties of undefined`.
