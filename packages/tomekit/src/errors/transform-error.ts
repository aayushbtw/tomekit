import { TomekitError } from "./tomekit-error";

/** The base of errors tomekit raises for a `transform`, or for a value it cannot serve. Reported as the cause of the entry's `ContentError`. */
class TransformError extends TomekitError {
  override name = "TransformError";
}

export { TransformError };
