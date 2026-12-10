import { TransformError } from "./transform-error";

/** A transform's `image()` points at a file whose size can't be read, eg a TIFF or an SVG without a size. */
class UnsupportedImageError extends TransformError {
  override name = "UnsupportedImageError";
  /** What was passed to `image()`. */
  readonly path: string;

  /** `file` is where `path` resolved, relative to the project root. */
  constructor(path: string, file: string, cause?: unknown) {
    super(
      `image(${JSON.stringify(path)}) points at ${file}, whose size can't be read. Use an AVIF, GIF, JPEG, PNG, SVG or WebP file, and give an SVG a viewBox or a width and height.`,
      { cause }
    );
    this.path = path;
  }
}

export { UnsupportedImageError };
