import type { LoadedCollection, LoadedDocument } from "./document";
import { ContentError } from "./errors";
import type { Issue } from "./errors";
import { isString } from "./kind";
import { Skipped } from "./skipped";
import { isFields, valuesAt } from "./value";

/** Key paths to collection names, keyed by the collection whose metadata holds them. */
type References = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** A collection after it loaded: the documents it kept, and the slugs it left out. */
interface ReferencedCollection extends LoadedCollection {
  /** Slugs of entries with errors. */
  broken: ReadonlySet<string>;
  /** Slugs a transform skipped, with the reason it gave. */
  skipped: ReadonlyMap<string, string | undefined>;
}

interface ReferenceResult {
  /** One per slug that does not resolve. */
  errors: ContentError[];
  /** Slugs of documents with a reference that does not resolve, by collection name. Left out like any broken document. */
  leftOut: ReadonlyMap<string, ReadonlySet<string>>;
}

interface CheckedDocument {
  collection: ReferencedCollection;
  document: LoadedDocument;
  /** Its place in the order documents are checked in. */
  index: number;
}

interface ReferencePath {
  path: readonly string[];
  /** The collection the slugs at `path` should be in. */
  target: string;
}

/** Calls `visit` with every slug at a referenced path of the document. */
function visitReferences(
  { output }: LoadedDocument,
  paths: readonly ReferencePath[],
  visit: (target: string, slug: string, keys: readonly string[]) => void
): void {
  if (output instanceof Skipped || !isFields(output)) {
    return;
  }

  for (const { path, target } of paths) {
    for (const { keys, value } of valuesAt(output.metadata, path)) {
      if (isString(value)) {
        visit(target, value, keys);
      }
    }
  }
}

/** The documents that point at each slug, by the slug's collection. */
type Referrers = ReadonlyMap<string, ReadonlyMap<string, CheckedDocument[]>>;

function indexReferrers(
  documents: readonly CheckedDocument[],
  pathsOf: (collection: string) => readonly ReferencePath[]
): Referrers {
  const referrers = new Map<string, Map<string, CheckedDocument[]>>();

  for (const entry of documents) {
    const paths = pathsOf(entry.collection.name);

    visitReferences(entry.document, paths, (target, slug) => {
      const bySlug =
        referrers.get(target) ?? new Map<string, CheckedDocument[]>();

      const pointing = bySlug.get(slug) ?? [];

      pointing.push(entry);
      bySlug.set(slug, pointing);
      referrers.set(target, bySlug);
    });
  }

  return referrers;
}

/**
 * Checks that every string at a referenced path is the slug of a document the
 * target collection kept. A document with one that is not is left out, which
 * can break references to it in turn, so each later pass checks the documents
 * that point at one just left out, until there are none.
 */
function checkReferences(
  collections: readonly ReferencedCollection[],
  references: References
): ReferenceResult {
  const byName = new Map(
    collections.map((collection) => [collection.name, collection])
  );

  const available = new Map(
    collections.map((collection) => [
      collection.name,
      new Set(collection.documents.map((document) => document.slug)),
    ])
  );

  const leftOut = new Map(
    collections.map((collection) => [collection.name, new Set<string>()])
  );

  const errors: ContentError[] = [];

  const pathsByName = new Map(
    collections.map(({ name }) => [
      name,
      Object.entries(references[name] ?? {}).map(([path, target]) => ({
        path: path.split("."),
        target,
      })),
    ])
  );

  function pathsOf(name: string): readonly ReferencePath[] {
    return pathsByName.get(name) ?? [];
  }

  function isLeftOut(name: string, slug: string): boolean {
    return leftOut.get(name)?.has(slug) === true;
  }

  function problem(name: string, slug: string): string | undefined {
    if (available.get(name)?.has(slug) === true) {
      return undefined;
    }

    const target = byName.get(name);
    const collection = JSON.stringify(name);

    if (target?.skipped.has(slug) === true) {
      const reason = target.skipped.get(slug);
      const because = reason === undefined ? "" : ` (${reason})`;

      return `"${slug}" in collection ${collection} is skipped${because}. Point at a document that is not skipped`;
    }

    if (target?.broken.has(slug) === true || isLeftOut(name, slug)) {
      return `"${slug}" in collection ${collection} has errors, so it is left out. Fix those first`;
    }

    return `no document in collection ${collection} has the slug "${slug}". Fix the slug, or add a document with it to ${collection}`;
  }

  function check(
    collection: ReferencedCollection,
    document: LoadedDocument
  ): void {
    if (isLeftOut(collection.name, document.slug)) {
      return;
    }

    const issues: Issue[] = [];

    visitReferences(
      document,
      pathsOf(collection.name),
      (target, slug, keys) => {
        const message = problem(target, slug);

        if (message !== undefined) {
          issues.push({
            ...document.locate?.(keys),
            message: `${keys.join(".")}: ${message}`,
          });
        }
      }
    );

    if (issues.length === 0) {
      return;
    }

    const subject = {
      collection: collection.name,
      file: document.file,
      slug: document.slug,
    };

    errors.push(...issues.map((issue) => new ContentError(subject, issue)));
    leftOut.get(collection.name)?.add(document.slug);
    available.get(collection.name)?.delete(document.slug);
  }

  for (const collection of collections) {
    for (const document of collection.documents) {
      check(collection, document);
    }
  }

  if (errors.length === 0) {
    return { errors, leftOut };
  }

  const documents = collections
    .flatMap((collection) =>
      collection.documents.map((document) => ({ collection, document }))
    )
    .map((entry, index) => ({ ...entry, index }));

  const referrers = indexReferrers(documents, pathsOf);

  function keptReferrers({ collection, document }: CheckedDocument) {
    const pointing = referrers.get(collection.name)?.get(document.slug) ?? [];

    return pointing.filter(
      (entry) => !isLeftOut(entry.collection.name, entry.document.slug)
    );
  }

  let previous = documents.filter(({ collection, document }) =>
    isLeftOut(collection.name, document.slug)
  );

  while (previous.length > 0) {
    const pass = new Set(previous.flatMap(keptReferrers));

    // A document later in the order breaks in this pass too, an earlier one in the next.
    for (const entry of pass) {
      for (const referrer of keptReferrers(entry)) {
        if (referrer.index > entry.index) {
          pass.add(referrer);
        }
      }
    }

    previous = [...pass].toSorted((a, b) => a.index - b.index);

    for (const { collection, document } of previous) {
      check(collection, document);
    }
  }

  return { errors, leftOut };
}

export {
  checkReferences,
  type ReferencedCollection,
  type ReferenceResult,
  type References,
};
