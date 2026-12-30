import { readFileSync } from "node:fs";
import path from "node:path";

import { MarkdownRenderError } from "./errors";

/** A heading of the rendered Markdown, eg for a table of contents. */
interface MarkdownHeading {
  /** The `id` on the heading's element, made as GitHub makes them. Empty, and left off the element, when the text has no letters or numbers. */
  id: string;
  /** From 1 to 6. */
  level: number;
  /** The heading as a reader sees it, without markup. */
  text: string;
}

/** A code block, as `highlight` receives it. */
interface MarkdownCodeBlock {
  /** The code, without the line break that ends its last line. */
  code: string;
  /** The first word after the opening fence, eg `ts`. */
  language: string | undefined;
  /** What follows the language, eg `title="a.ts" {1,3}`. */
  meta: string | undefined;
}

/** Options for {@link renderMarkdown}. */
interface RenderMarkdownOptions {
  /**
   * Returns the HTML for a code block, which replaces the whole block, `<pre>`
   * included. Without it, code is escaped and put in `<pre><code>`.
   *
   * @example
   * ```ts
   * // import { createHighlighter } from "shiki";
   * const highlighter = await createHighlighter({
   *   langs: ["ts"],
   *   themes: ["github-dark"],
   * });
   *
   * renderMarkdown("```ts\nlet a = 1;\n```", {
   *   highlight: ({ code, language = "text" }) =>
   *     highlighter.codeToHtml(code, { lang: language, theme: "github-dark" }),
   * });
   * ```
   */
  highlight?: (block: MarkdownCodeBlock) => string;
}

/** What {@link renderMarkdown} returns. */
interface RenderedMarkdown {
  /** In document order. */
  headings: MarkdownHeading[];
  html: string;
}

/** What `blood/markdown.blood` exports. A pointer or a length comes back as a signed number. */
interface RendererExports {
  __wasm_call_ctors: () => void;
  blood_alloc: (size: number, align: number) => number;
  blood_free: (pointer: number, size: number) => void;
  memory: { readonly buffer: ArrayBuffer };
  render: (
    source: number,
    sourceLength: number,
    splitCode: number,
    output: number,
    outputLength: number
  ) => number;
}

interface WasmBuffer {
  pointer: number;
  size: number;
}

// Node's types leave these out, and TypeScript's own come only with the whole DOM.
declare const WebAssembly: {
  Instance: new (module: WebAssembly.Module) => { exports: RendererExports };
  Module: new (bytes: Uint8Array) => WebAssembly.Module;
};

function unsigned(value: number): number {
  // oxlint-disable-next-line no-bitwise -- the shift is JavaScript's conversion to an unsigned 32-bit integer.
  return value >>> 0;
}

const encoder = new TextEncoder();

// Keeps a byte order mark that is part of the text.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

class Renderer {
  readonly #exports: RendererExports;
  #output: WasmBuffer;
  #source: WasmBuffer;

  constructor(module: WebAssembly.Module) {
    const { exports } = new WebAssembly.Instance(module);

    exports.__wasm_call_ctors();
    this.#exports = exports;
    this.#source = this.#allocate(65_536);
    this.#output = this.#allocate(262_144);
  }

  /** The pieces `render` in `blood/markdown.blood` describes. */
  render(markdown: string, splitCode: boolean): string[] {
    // NUL separates the pieces, and CommonMark replaces it anyway.
    const source = markdown.replaceAll("\0", "\u{FFFD}");

    // A UTF-16 unit takes at most three bytes in UTF-8.
    this.#source = this.#fit(this.#source, source.length * 3);
    const { written } = encoder.encodeInto(source, this.#bytes(this.#source));
    let length = this.#run(written, splitCode);

    if (length > this.#output.size) {
      this.#output = this.#fit(this.#output, length);
      length = this.#run(written, splitCode);
    }

    return decoder
      .decode(this.#bytes(this.#output).subarray(0, length))
      .split("\0");
  }

  #run(sourceLength: number, splitCode: boolean): number {
    return unsigned(
      this.#exports.render(
        this.#source.pointer,
        sourceLength,
        Number(splitCode),
        this.#output.pointer,
        this.#output.size
      )
    );
  }

  /** Made for each use, because growing the memory detaches earlier views. */
  #bytes({ pointer, size }: WasmBuffer): Uint8Array {
    return new Uint8Array(this.#exports.memory.buffer, pointer, size);
  }

  #allocate(size: number): WasmBuffer {
    const pointer = unsigned(this.#exports.blood_alloc(size, 16));

    if (pointer === 0) {
      throw new RangeError(`out of memory allocating ${size} bytes`);
    }

    return { pointer, size };
  }

  #fit(buffer: WasmBuffer, size: number): WasmBuffer {
    if (size <= buffer.size) {
      return buffer;
    }

    this.#exports.blood_free(buffer.pointer, buffer.size);

    return this.#allocate(size);
  }
}

let wasm: WebAssembly.Module | undefined;
let renderer: Renderer | undefined;

function piecesOf(markdown: string, splitCode: boolean): string[] {
  wasm ??= new WebAssembly.Module(
    readFileSync(path.join(import.meta.dirname, "markdown.wasm"))
  );

  try {
    renderer ??= new Renderer(wasm);

    return renderer.render(markdown, splitCode);
  } catch (error) {
    // Its memory may be corrupt, so the next call starts a new one.
    renderer = undefined;

    throw new MarkdownRenderError(error);
  }
}

// GitHub keeps letters, marks, numbers, connectors such as `_`, hyphens and spaces.
const NOT_IN_ID = /[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\- ]/gu;

/** `taken` maps each of the document's ids so far to the last number added to it. */
function headingId(text: string, taken: Map<string, number>): string {
  const base = text
    .toLowerCase()
    .replaceAll(NOT_IN_ID, "")
    .replaceAll(" ", "-");

  if (!/[\p{Alphabetic}\p{Nd}]/u.test(base)) {
    return "";
  }

  let count = taken.get(base) ?? 0;
  let id = base;

  while (taken.has(id)) {
    count += 1;
    id = `${base}-${count}`;
  }

  taken.set(base, count);

  if (id !== base) {
    taken.set(id, 0);
  }

  return id;
}

/**
 * Renders GitHub Flavored Markdown to HTML, inside a `transform`. Raw HTML
 * and every URL pass through, so render only Markdown you trust.
 *
 * @example
 * ```ts
 * const { headings, html } = renderMarkdown("## Setup\n\nRun **this**.");
 * html // '<h2 id="setup">Setup</h2>\n<p>Run <strong>this</strong>.</p>\n'
 * headings // [{ level: 2, id: "setup", text: "Setup" }]
 * ```
 */
function renderMarkdown(
  markdown: string,
  { highlight }: RenderMarkdownOptions = {}
): RenderedMarkdown {
  const [first = "", ...pieces] = piecesOf(markdown, highlight !== undefined);
  const headings: MarkdownHeading[] = [];
  const ids = new Map<string, number>();
  let html = first;

  for (let index = 0; index < pieces.length;) {
    const level = Number(pieces[index]);

    if (level > 0) {
      const [, text = "", rest = ""] = pieces.slice(index, index + 3);
      const id = headingId(text, ids);

      headings.push({ id, level, text });
      html += `<h${level}${id === "" ? "" : ` id="${id}"`}>${rest}`;
      index += 3;
    } else {
      const [, language = "", meta = "", code = "", rest = ""] = pieces.slice(
        index,
        index + 5
      );

      const block = {
        code,
        language: language === "" ? undefined : language,
        meta: meta === "" ? undefined : meta,
      };

      html += `${highlight?.(block) ?? ""}\n${rest}`;
      index += 5;
    }
  }

  return { headings, html };
}

export {
  type MarkdownCodeBlock,
  type MarkdownHeading,
  type RenderedMarkdown,
  renderMarkdown,
  type RenderMarkdownOptions,
};
