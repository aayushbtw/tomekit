import { TransformError } from "./transform-error";

/** A transform's `image()` points at a file that does not exist. The original error is the `cause`. */
class MissingImageError extends TransformError {
  override name = "MissingImageError";
  /** What was passed to `image()`. */
  readonly path: string;

  /** `file` is where `path` resolved, relative to the project root. */
  constructor(path: string, file: string, cause: unknown) {
    super(
      `image(${JSON.stringify(path)}) points at ${file}, which does not exist. Pass a path relative to the document's file, eg "./cover.jpg" for an image next to it.`,
      { cause }
    );
    this.path = path;
  }
}

export { MissingImageError };
