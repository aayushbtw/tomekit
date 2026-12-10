import { TransformError } from "./transform-error";

/** A `textModule()` got an extension that can't name a file. */
class InvalidModuleExtensionError extends TransformError {
  override name = "InvalidModuleExtensionError";

  /** `extension` is what was passed to `textModule()`. */
  constructor(extension: string) {
    super(
      `textModule() got the extension ${JSON.stringify(extension)}, but it takes letters and digits only, without the dot, eg "mdx".`
    );
  }
}

export { InvalidModuleExtensionError };
