import { TransformError } from "./transform-error";

/** Content holds a value that cannot be written into a module, eg a function or a class instance. */
class UnserializableValueError extends TransformError {
  override name = "UnserializableValueError";

  /** `what` reads as a noun phrase, eg `a function`; `at` is the key path, or `""` for the root. */
  constructor(what: string, at: string) {
    const where = at === "" ? "" : ` at ${at}`;
    super(
      `cannot write ${what}${where} into content. Use plain objects, arrays, strings, numbers, booleans, null, Dates, Maps, Sets, URLs or RegExps, not subclasses of them.`
    );
  }
}

export { UnserializableValueError };
