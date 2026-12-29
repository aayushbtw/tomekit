import type { LoadedCollection, LoadedDocument } from "./document";
import { ContentError } from "./errors";
import type { Issue } from "./errors";
import { label } from "./errors/content-error";
import { isNumber, isString } from "./kind";
import { Skipped } from "./skipped";
import { isFields, valuesAt } from "./value";

/** Key paths whose values no two documents may share, keyed by the collection whose metadata holds them. */
type Unique = Readonly<Record<string, readonly string[]>>;

interface UniqueResult {
  /** One per value a document repeats from an earlier one. */
  errors: ContentError[];
  /** Slugs of documents that repeat a value, by collection name. Left out like any broken document. */
  leftOut: ReadonlyMap<string, ReadonlySet<string>>;
}

type Owners = Map<number | string, LoadedDocument>;

/**
 * Checks that no two documents in a collection hold the same string or number
 * at a unique path. In loader order the first document keeps a value, and each
 * later one that holds it is left out. A document left out holds no values, so
 * it never fails another.
 */
function checkUnique(
  collections: readonly LoadedCollection[],
  unique: Unique
): UniqueResult {
  const errors: ContentError[] = [];
  const leftOut = new Map<string, Set<string>>();
  // A Map, since `unique.toString` is a function when no collection sets it.
  const byName = new Map(Object.entries(unique));

  for (const collection of collections) {
    const removed = new Set<string>();
    leftOut.set(collection.name, removed);

    const paths = new Map(
      (byName.get(collection.name) ?? []).map((path): [string, Owners] => [
        path,
        new Map(),
      ])
    );

    for (const document of collection.documents) {
      const { output } = document;

      if (output instanceof Skipped || !isFields(output)) {
        continue;
      }

      const held: { owners: Owners; value: number | string }[] = [];
      const issues: Issue[] = [];

      for (const [path, owners] of paths) {
        for (const { keys, value } of valuesAt(
          output.metadata,
          path.split(".")
        )) {
          if (!isString(value) && !isNumber(value)) {
            continue;
          }

          const first = owners.get(value);

          if (first === undefined) {
            held.push({ owners, value });
            continue;
          }

          const shown = isString(value) ? JSON.stringify(value) : String(value);

          // Entries from one data file share it, so only the slug tells them apart.
          const by = label({
            collection: collection.name,
            file: first.file === document.file ? undefined : first.file,
            slug: first.slug,
          });

          issues.push({
            ...document.locate?.(keys),
            message: `${keys.join(".")}: ${shown} is already used by ${by}. Change one of them`,
          });
        }
      }

      if (issues.length === 0) {
        for (const { owners, value } of held) {
          owners.set(value, document);
        }

        continue;
      }

      const subject = {
        collection: collection.name,
        file: document.file,
        slug: document.slug,
      };

      errors.push(...issues.map((issue) => new ContentError(subject, issue)));
      removed.add(document.slug);
    }
  }

  return { errors, leftOut };
}

export { checkUnique, type Unique, type UniqueResult };
