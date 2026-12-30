/**
 * Flattens an intersection into one object type for display.
 *
 * @internal
 */
// Intersecting with an empty object makes TypeScript print the resolved fields instead of the alias.
type Prettify<TValue> = { [TKey in keyof TValue]: TValue[TKey] } & Record<
  never,
  never
>;

/**
 * What a lookup accepts: any string built at runtime, but a literal must be one
 * of `TKnown`, so a typo fails to compile. Without known values, any literal.
 *
 * @internal
 */
// Only a literal key makes a `Record` with a required field: `string` and template literals make an index signature, which `{}` fits.
type LookupKey<TKey extends string, TKnown extends string> = [TKnown] extends [
  never,
]
  ? TKey
  : Record<never, never> extends Record<TKey, true>
    ? TKey
    : TKnown;

/**
 * One collection's documents. Everything is built ahead of time, so reads are synchronous.
 *
 * @example
 * ```ts
 * import { posts } from "tomekit/content";
 *
 * posts.documents().filter((post) => post.metadata.tags.includes("vite"));
 * posts.get("hello-world").metadata.title;
 * posts.slugs(); // ["hello-world", "setup"]
 * ```
 */
interface Collection<
  TDocument,
  TSlug extends string = string,
  TKnownSlug extends TSlug = never,
> {
  /** Every document, in the order its loader returned them, eg file path order for `directory`. Sort, filter and slice it like any array. */
  documents(this: void): readonly TDocument[];
  /**
   * The document with this slug. A slug that exists returns its document.
   *
   * @example
   * ```ts
   * posts.get("hello-world").metadata.title;
   * ```
   */
  // Method syntax, so a collection with known slugs still fits a helper that takes `Collection<T>`.
  // `TKnownSlug` is its own parameter, not a conditional on `TSlug`, which would stop that fit.
  // Without known slugs it is `never`, so this overload takes nothing and every lookup may be `undefined`.
  // `this: void` tells lint that destructuring a member from a collection is safe.
  get(this: void, slug: TKnownSlug): TDocument;
  /**
   * The document with this slug, or `undefined` if there is none, eg for a
   * route param.
   *
   * @example
   * ```ts
   * const post = posts.get(params.slug);
   * if (!post) throw notFound();
   * ```
   */
  get<TKey extends string>(
    this: void,
    slug: LookupKey<TKey, TKnownSlug>
  ): TDocument | undefined;
  /**
   * Whether a document has this slug. Narrows a route param to the
   * collection's slugs, so `get` then returns the document.
   *
   * @example
   * ```ts
   * if (posts.has(params.slug)) posts.get(params.slug).metadata.title;
   * ```
   */
  // Narrows to `TSlug`, not `TKnownSlug`: a predicate on `TKnownSlug` would stop the fit described above.
  has(this: void, slug: string): slug is TSlug;
  /** Every slug, in the same order as `documents()`. */
  slugs(this: void): readonly TSlug[];
}

/**
 * Every collection, without the generated name and slug types.
 *
 * @internal
 */
interface Collections<TDocument> {
  /** The collection with this name, or `undefined` if there is none. */
  get(this: void, name: string): Collection<TDocument> | undefined;
  /** Whether a collection has this name. */
  has(this: void, name: string): boolean;
  /** Every collection name, in config order. */
  names(this: void): readonly string[];
}

/**
 * Wraps a collection's documents for the generated `tomekit/content` module.
 *
 * @internal
 */
function createCollection<TDocument extends { readonly slug: string }>(
  documents: readonly TDocument[]
): Collection<TDocument> {
  const slugs = documents.map((document) => document.slug);

  const bySlug = new Map(
    documents.map((document) => [document.slug, document])
  );

  function get(slug: never): TDocument;
  function get(slug: string): TDocument | undefined;
  function get(slug: string): TDocument | undefined {
    return bySlug.get(slug);
  }

  function has(slug: string): slug is string {
    return bySlug.has(slug);
  }

  return {
    documents: () => documents,
    get,
    has,
    slugs: () => slugs,
  };
}

/**
 * Builds the `collections` export of the generated `tomekit/content` module,
 * keyed by name in config order.
 *
 * @internal
 */
function createCollections<TDocument>(
  byName: Readonly<Record<string, Collection<TDocument>>>
): Collections<TDocument> {
  const names = Object.keys(byName);

  function has(name: string): boolean {
    return Object.hasOwn(byName, name);
  }

  return {
    get: (name) => (has(name) ? byName[name] : undefined),
    has,
    names: () => names,
  };
}

/** What holds a Date, or something that does. */
interface DateParent {
  [key: string]: DateParent;
}

/** Where some documents hold a Date: the keys down to its parent, its own key, then those documents' indexes and times, `null` for an invalid Date. */
type DatesAt = readonly [
  parents: readonly string[],
  key: string,
  found: readonly [
    indexes: readonly number[],
    times: readonly (number | null)[],
  ],
];

/**
 * Puts the Dates JSON can't hold back into `documents`, for the generated
 * `tomekit/content` module. Uses only the globals a collection can't be named
 * after.
 *
 * @internal
 */
function restoreDates(
  documents: readonly DateParent[],
  dates: readonly DatesAt[]
): readonly DateParent[] {
  for (const [parents, key, [indexes, times]] of dates) {
    for (const [position, index] of indexes.entries()) {
      let parent = documents[index];

      for (const name of parents) {
        parent = parent?.[name];
      }

      if (parent !== undefined) {
        // `null` alone would give 1970, not an invalid Date.
        Object.assign(parent, { [key]: new Date(times[position] ?? "") });
      }
    }
  }

  return documents;
}

export {
  type Collection,
  type Collections,
  createCollection,
  createCollections,
  type DateParent,
  type DatesAt,
  type LookupKey,
  type Prettify,
  restoreDates,
};
