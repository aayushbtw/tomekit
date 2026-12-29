---
title: Profile
description: See where a build's time goes.
section: Tools
order: 3
---

Set `TOMEKIT_PROFILE=1` to print where each build's time went. It works the same with the Vite plugin, `tomekit build`, `tomekit watch` and `tomekit/register`:

```sh title="Terminal"
TOMEKIT_PROFILE=1 vite build
```

```txt title="Output"
[tomekit] profile of a build of 1000 documents in 319.2 ms
  snapshot           0.1 ms
  config            75.5 ms
  collections      235.0 ms
    parse           21.9 ms  1000 files
    validate         2.9 ms
    transform       75.7 ms  1000 entries
    serialize       13.9 ms
    hash             0.0 ms
    other          120.5 ms  reading files, loaders, code after an await
  unique             0.1 ms
  references         0.6 ms
  generate           3.2 ms
  write              4.6 ms
  other              0.0 ms
Stages add up to the total. Indented phases are CPU time summed over entries, and add up to collections.
```

The unindented rows are stages. They run one after another, so they add up to the total:

- `snapshot`: checking whether anything changed since the last build. When nothing did, `vite build`, `tomekit build` and `tomekit/register` stop here and every other row is 0. See [Builds where nothing changed](/transform#builds-where-nothing-changed).
- `config`: importing `tomekit.config.ts`, at startup and again when it or a file it imports changes, and working out whether the cache still holds.
- `collections`: running every loader, schema and transform.
- `unique`: checking [unique fields](/collections#unique-fields).
- `references`: checking [references](/collections#references) between collections.
- `generate`: building the `tomekit/content` module.
- `write`: writing `.tomekit/`, including the types, the cache and the snapshot the next build checks. Listing the content folders for the snapshot starts in `references` and overlaps the writes.

The indented rows split `collections`. Entries are built in parallel, so each row is the time spent in that step, added up over every entry:

- `parse`: reading frontmatter and YAML or JSON files with `directory()`. In dev, `vite build --watch` and `tomekit watch`, only files that changed are parsed; the rest count as reused.
- `validate`: your schema.
- `transform`: your `transform`. Entries that didn't change are reused from the [cache](/transform#caching) without calling it.
- `serialize`: checking and serializing documents for the module.
- `hash`: telling changed entries apart, for collections with a `transform`, and for every collection in dev, `vite build --watch` and `tomekit watch`.
- `other`: what is left, mostly waiting on files and your loaders. A step that awaits something counts only up to its first `await`, so the rest of an async `transform` lands here too.

With the Vite plugin, the rest of `vite build` is Vite's own work, eg bundling your app.

Tools can read the same numbers without parsing the text: each build is recorded as a `performance.measure` named `tomekit`, with the rows in its `detail`.
