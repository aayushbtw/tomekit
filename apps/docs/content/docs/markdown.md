---
title: Markdown
description: Render Markdown once, at build time, to HTML or a tree your components render.
section: Content
order: 1
---

A document's `body` is the Markdown text after the frontmatter. Render it in `transform`, so it's rendered once while Vite builds and pages only read the result.

## To HTML

Return the HTML as the body:

```ts title="tomekit.config.ts"
import { marked } from "marked";
import { defineConfig, directory } from "tomekit";
import { z } from "zod";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body }) => ({ body: marked.parse(body, { async: false }) }),
    },
  },
});
```

`body` is then typed as `string`, and a page sets it as HTML, eg with `dangerouslySetInnerHTML` in React. The HTML can't hold your own components.

## To a tree

To render Markdown with your own components, return a parsed tree instead. The tree is plain data, so it's written into the generated module like any other value, and the page renders it without a Markdown parser in its bundle. [TanStack Start](/tanstack-start) shows this with `@tanstack/markdown`.

For components written inside the content itself, use [MDX](/mdx).

## Lazy bodies

Every body is part of `tomekit/content`, so a page that only lists titles still loads every post's body. With many or long posts, return the body with `valueModule` instead. tomekit writes it to its own module in `.tomekit/modules`, and the document's `body` becomes that module's path, typed as `Module<{ default: T }>`:

```ts title="tomekit.config.ts"
import { marked } from "marked";
import { defineConfig, directory, valueModule } from "tomekit";
import { z } from "zod";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body }) => ({
        body: valueModule(marked.parse(body, { async: false })),
      }),
    },
  },
});
```

Pass the body to `importModule` from `tomekit/content-modules` to load it:

```ts title="src/server/posts.ts"
import { posts } from "tomekit/content";
import { importModule } from "tomekit/content-modules";

const { default: html } = await importModule(posts.get("hello-world").body);
```

The bundler puts each body in its own chunk, so a page loads only the bodies it renders, and a script that reads metadata through [`tomekit/register`](/register) loads none. [MDX](/mdx#rendering) shows `importModule` in a page component.

- `valueModule` takes any value `transform` can return, eg a tree for your components, and the module exports it as it was.
- `valueModule` can only be the body. Anywhere else, the build fails.
- The module is at `.tomekit/modules/<collection>/<slug>.<hash>.js`. When a document is removed, renamed or skipped, the next build deletes its module.

In dev, server code that runs in Node reads documents from JSON files in `.tomekit/dev`, so many or long posts cost little memory and time. A collection still goes through Vite when one of its documents holds an image or something else JSON can't, eg a `Map`, or when the code runs outside Node, eg in `workerd`.

## Headings

`transform` can return `metadata` too, eg the headings for a table of contents, collected from the same parse:

```ts title="tomekit.config.ts"
import { collectMarkdownHeadings } from "@tanstack/markdown/extensions/headings";
import { parseMarkdown } from "@tanstack/markdown/parser";

transform: ({ body, metadata }) => {
  const document = parseMarkdown(body, { headingIds: true });
  const headings = collectMarkdownHeadings(document);

  return { body: document, metadata: { ...metadata, headings } };
},
```
