---
title: Markdown
description: Render Markdown once, at build time, to HTML or a tree your components render.
section: Content
order: 1
---

A document's `body` is the Markdown text after the frontmatter. Render it in `transform`, so it's rendered once while Vite builds and pages only read the result.

## To HTML

Use `renderMarkdown` from `tomekit/markdown`. It ships with tomekit, so nothing else needs installing:

```ts title="tomekit.config.ts"
import { defineConfig, directory } from "tomekit";
import { renderMarkdown } from "tomekit/markdown";
import { z } from "zod";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body }) => ({ body: renderMarkdown(body).html }),
    },
  },
});
```

`body` is then typed as `string`, and a page sets it as HTML, eg with `dangerouslySetInnerHTML` in React. The HTML can't hold your own components.

`renderMarkdown` renders GitHub Flavored Markdown (tables, strikethrough, task lists and bare links) and adds GitHub-style `id` attributes to headings. A bare URL right after a letter, a colon or an HTML tag stays text, so put a space before it.

## Headings and highlighting

`renderMarkdown` returns `{ headings, html }`. `headings` lists each heading in document order as `{ id, level, text }` for a table of contents. A heading whose text has no letters or numbers gets an empty `id` and no `id` attribute in the HTML.

Pass `highlight` to replace each code block with your own HTML, `<pre>` included. Without it, code is escaped inside `<pre><code>`. `highlight` receives `{ code, language, meta }` and is synchronous, so create a Shiki highlighter before `renderMarkdown` runs. List every language your posts use in `langs`, since Shiki throws on any other, which fails the post:

```ts title="tomekit.config.ts"
import { createHighlighter } from "shiki";
import { defineConfig, directory } from "tomekit";
import { renderMarkdown } from "tomekit/markdown";
import { z } from "zod";

const highlighter = await createHighlighter({
  langs: ["ts", "sh"],
  themes: ["github-dark"],
});

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body, metadata }) => {
        const { headings, html } = renderMarkdown(body, {
          highlight: ({ code, language = "text" }) =>
            highlighter.codeToHtml(code, {
              lang: language,
              theme: "github-dark",
            }),
        });

        return { body: html, metadata: { ...metadata, headings } };
      },
    },
  },
});
```

## Limits and other renderers

Raw HTML and every kind of link URL pass through, `javascript:` included, so render only Markdown you trust, or sanitize the HTML. `renderMarkdown` has no footnotes and no plugins.

When you need those, use `marked`, `remark` or another renderer in `transform`:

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

## To a tree

To render Markdown with your own components, return a parsed tree instead. The tree is plain data, so it's written into the generated module like any other value, and the page renders it without a Markdown parser in its bundle. [TanStack Start](/tanstack-start) shows this with `@tanstack/markdown`.

Its headings can come from the same parse:

```ts title="tomekit.config.ts"
import { collectMarkdownHeadings } from "@tanstack/markdown/extensions/headings";
import { parseMarkdown } from "@tanstack/markdown/parser";

transform: ({ body, metadata }) => {
  const document = parseMarkdown(body, { headingIds: true });
  const headings = collectMarkdownHeadings(document);

  return { body: document, metadata: { ...metadata, headings } };
},
```

For components written inside the content itself, use [MDX](/mdx).

## Lazy bodies

Every body is part of `tomekit/content`, so a page that only lists titles still loads every post's body. With many or long posts, return the body with `valueModule` instead. tomekit writes it to its own module in `.tomekit/modules`, and the document's `body` becomes that module's path, typed as `Module<{ default: T }>`:

```ts title="tomekit.config.ts"
import { defineConfig, directory, valueModule } from "tomekit";
import { renderMarkdown } from "tomekit/markdown";
import { z } from "zod";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: ({ body }) => ({
        body: valueModule(renderMarkdown(body).html),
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
