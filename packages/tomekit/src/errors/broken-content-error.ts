import { label } from "./content-error";
import type { ContentError } from "./content-error";
import { TomekitError } from "./tomekit-error";

function headingOf(errors: readonly ContentError[]): string {
  const isCollectionBroken = errors.some(
    ({ file, slug }) => file === undefined && slug === undefined
  );

  if (isCollectionBroken) {
    return `${errors.length} ${errors.length === 1 ? "problem" : "problems"} in your content:`;
  }

  const count = new Set(errors.map((error) => label(error))).size;

  const noun = errors.every((error) => error.file !== undefined)
    ? ["content file has", "content files have"]
    : ["entry has", "entries have"];

  return `${count} ${count === 1 ? noun[0] : noun[1]} errors:`;
}

/** Every broken entry in a build, one per line. */
class BrokenContentError extends TomekitError {
  override name = "BrokenContentError";
  /** One per problem, so an entry with two problems appears twice. */
  readonly errors: readonly ContentError[];

  constructor(errors: readonly ContentError[]) {
    super(
      [headingOf(errors), ...errors.map((error) => error.message)].join("\n")
    );
    this.errors = errors;
  }
}

export { BrokenContentError };
