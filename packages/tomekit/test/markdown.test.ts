import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { MarkdownRenderError } from "../src/errors";
import { renderMarkdown } from "../src/markdown";
import type { MarkdownCodeBlock } from "../src/markdown";
import commonmark from "./fixtures/commonmark-0.31.2.json";
import gfm from "./fixtures/gfm-0.29.json";

function htmlOf(markdown: string): string {
  return renderMarkdown(markdown).html;
}

/** The HTML without heading ids, which the specs don't have. */
function withoutIds(markdown: string): string {
  return htmlOf(markdown).replaceAll(/(?<=<h\d) id="[^"]*"/gu, "");
}

function failuresIn(examples: typeof commonmark): number[] {
  return examples
    .filter(({ html, markdown }) => withoutIds(markdown) !== html)
    .map(({ example }) => example);
}

function idsOf(markdown: string): string[] {
  return renderMarkdown(markdown).headings.map(({ id }) => id);
}

describe(renderMarkdown, () => {
  it("renders CommonMark's examples as the spec does, except that GFM links bare URLs", () => {
    expect(failuresIn(commonmark)).toStrictEqual([602, 606, 608, 611, 612]);
    expect(htmlOf("https://example.com")).toBe(
      '<p><a href="https://example.com">https://example.com</a></p>\n'
    );
  });

  it("renders GFM's extensions as the spec does, except that no tag is filtered", () => {
    expect(failuresIn(gfm)).toStrictEqual([652]);
    expect(htmlOf('<iframe src="/a"></iframe>\n\n[a](javascript:b)')).toBe(
      '<iframe src="/a"></iframe>\n<p><a href="javascript:b">a</a></p>\n'
    );
  });

  it("puts the checkbox of a task with paragraphs inside the first one", () => {
    expect(htmlOf("- [x] a\n\n  b")).toBe(
      '<ul>\n<li>\n<p><input checked="" disabled="" type="checkbox"> a</p>\n<p>b</p>\n</li>\n</ul>\n'
    );
  });

  it("gives headings GitHub's ids, numbered per call", () => {
    const markdown =
      "# Setup\n# Setup\n# Setup-1\n# Setup\n# Café `snake_case` & 日本語 v1.2\n# 🎉\n# 🎉 🎉";

    const ids = [
      "setup",
      "setup-1",
      "setup-1-1",
      "setup-2",
      "café-snake_case--日本語-v12",
      "",
      "",
    ];

    expect(idsOf(markdown)).toStrictEqual(ids);
    expect(idsOf(markdown)).toStrictEqual(ids);
    expect(htmlOf("# Setup\n# 🎉\n# 🎉")).toBe(
      '<h1 id="setup">Setup</h1>\n<h1>🎉</h1>\n<h1>🎉</h1>\n'
    );
  });

  it("returns every heading's level and text as a reader sees it", () => {
    expect(
      renderMarkdown(
        "# *A* &amp; `<b>`\n\n> ## [B](/b) ![logo](/c)<br>\n\nC\n---"
      ).headings
    ).toStrictEqual([
      { id: "a--b", level: 1, text: "A & <b>" },
      { id: "b-", level: 2, text: "B " },
      { id: "c", level: 2, text: "C" },
    ]);
  });

  it("puts the HTML from highlight in place of each code block", () => {
    const blocks: MarkdownCodeBlock[] = [];

    const { html } = renderMarkdown(
      'a\n\n```ts title="a &amp; b"  {1}\nif (a < b) {}\n\n```\n\n- b\n\n      c\n\n```\n```',
      {
        highlight: (block) => {
          blocks.push(block);

          return `<figure>${blocks.length}</figure>`;
        },
      }
    );

    expect(blocks).toStrictEqual([
      {
        code: "if (a < b) {}\n",
        language: "ts",
        meta: 'title="a & b"  {1}',
      },
      { code: "c", language: undefined, meta: undefined },
      { code: "", language: undefined, meta: undefined },
    ]);
    expect(html).toBe(
      "<p>a</p>\n<figure>1</figure>\n<ul>\n<li>\n<p>b</p>\n<figure>2</figure>\n</li>\n</ul>\n<figure>3</figure>\n"
    );
  });

  it("passes on what highlight throws, and still renders after it", () => {
    const thrown = new Error("no such language");

    expect(() =>
      renderMarkdown("```x\n```", {
        highlight: () => {
          throw thrown;
        },
      })
    ).toThrow(thrown);
    expect(htmlOf("a")).toBe("<p>a</p>\n");
  });

  it("replaces what can't be in HTML: NUL and half of a surrogate pair", () => {
    expect(htmlOf("a\0b \uD83D c \uDE00\n\n```\n\0\n```")).toBe(
      "<p>a\u{FFFD}b \u{FFFD} c \u{FFFD}</p>\n<pre><code>\u{FFFD}\n</code></pre>\n"
    );
  });

  it("renders a text larger than its first buffers", () => {
    const paragraph = "é<".repeat(400_000);

    expect(htmlOf(paragraph)).toBe(
      `<p>${paragraph.replaceAll("<", "&lt;")}</p>\n`
    );
  });

  it("explains a crash, and still renders after it", () => {
    // Bytes that aren't UTF-8 crash the renderer. No string becomes them, so this stands in for running out of memory.
    const encode = vi.spyOn(TextEncoder.prototype, "encodeInto");
    onTestFinished(() => {
      encode.mockRestore();
    });
    encode.mockImplementationOnce((_, bytes) => {
      const source = [91, 208, 158, 176, 153, 93, 10, 10, 91, 153, 93, 58, 108];
      bytes.set(source);

      return { read: 0, written: source.length };
    });

    expect(() => htmlOf("a")).toThrow(MarkdownRenderError);
    expect(htmlOf("a")).toBe("<p>a</p>\n");
  });
});
