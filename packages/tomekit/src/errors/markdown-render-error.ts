import { TransformError } from "./transform-error";

/** `renderMarkdown()` stopped partway through a text, eg because it ran out of memory. The original error is the `cause`. */
class MarkdownRenderError extends TransformError {
  override name = "MarkdownRenderError";

  constructor(cause: unknown) {
    super(
      "renderMarkdown() can't render this Markdown: the renderer crashed. Split the text, or render halves of it to find the part that fails.",
      { cause }
    );
  }
}

export { MarkdownRenderError };
