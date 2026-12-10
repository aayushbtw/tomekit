import { TransformError } from "./transform-error";

/** A transform's `readFile` points at a file that does not exist. The original error is the `cause`. */
class MissingFileError extends TransformError {
  override name = "MissingFileError";

  /** `path` is what was passed to `readFile`; `cause` is what opening it threw. */
  constructor(path: string, cause: unknown) {
    super(
      `readFile(${JSON.stringify(path)}) points at a file that does not exist. Pass a path relative to the project root, eg next to \`file.path\`.`,
      { cause }
    );
  }
}

export { MissingFileError };
