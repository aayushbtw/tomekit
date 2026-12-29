import type { Glob } from "./directory";
import type { ImageInfo } from "./image";
import type { FileModule, Module } from "./module";
import type { Prettify } from "./query";
import type { Skipped } from "./skipped";
import type { ContentValue } from "./value";

/**
 * Any validator that implements [Standard Schema](https://standardschema.dev),
 * eg Zod, Valibot or ArkType.
 */
// Only the part of Standard Schema v1 tomekit reads, so no validator is a dependency.
interface StandardSchema<TOutput = unknown> {
  readonly "~standard": {
    readonly types?: { readonly output: TOutput };
    readonly validate: (
      value: ContentValue
    ) => StandardResult<TOutput> | Promise<StandardResult<TOutput>>;
  };
}

type StandardResult<TOutput> =
  | { readonly issues?: undefined; readonly value: TOutput }
  | {
      readonly issues: readonly {
        readonly message: string;
        readonly path?: readonly (
          | PropertyKey
          | { readonly key: PropertyKey }
        )[];
      }[];
    };

type InferOutput<TSchema> =
  TSchema extends StandardSchema<infer TOutput> ? TOutput : never;

/** Where a document's file lives. */
interface FileInfo {
  /** Relative to the project root, eg `content/guides/setup.md`. */
  path: string;
}

/**
 * A document before `transform`: its metadata as the schema produced it, and
 * the entry's body.
 *
 * @example
 * ```ts
 * // One transform shared by several collections
 * function withUrl<TMetadata extends object>(
 *   { metadata, slug }: Source<TMetadata>,
 *   { collection }: TransformContext
 * ) {
 *   return { metadata: { ...metadata, url: `/${collection}/${slug}` } };
 * }
 * ```
 */
interface Source<
  TMetadata = unknown,
  TFile extends FileInfo | undefined = FileInfo | undefined,
> {
  /** The entry's body, eg a file's text after the frontmatter block. */
  body: string;
  /** Where the entry's file lives, or `undefined` when its loader gave none. */
  file: TFile;
  /** The entry's metadata, as the collection's schema produced it. */
  metadata: TMetadata;
  /** The document's key in its collection, eg `guides/setup`. */
  slug: string;
}

/**
 * One document as a loader returns it, before the schema and `transform`.
 *
 * @example
 * ```ts
 * const hello: Entry = { body: "# Hello", metadata: { title: "Hello" }, slug: "hello" };
 * ```
 */
interface Entry<TFile extends FileInfo | undefined = FileInfo | undefined> {
  /**
   * Becomes the document's `body`, eg a file's text after the frontmatter.
   *
   * @default ""
   */
  body?: string;
  /** Where the entry's file lives, when it has one. */
  file?: TFile;
  /**
   * Validated by the collection's schema next.
   *
   * @default {}
   */
  metadata?: object;
  /** The document's key in its collection, eg `guides/setup`. A non-empty string, unique in the collection. */
  slug: string;
}

/**
 * What a loader's `load` receives.
 *
 * @example
 * ```ts
 * const pages: Loader = {
 *   load: async ({ collection }) => ({
 *     entries: await (await fetch(`https://cms.example.com/${collection}`)).json(),
 *   }),
 * };
 * ```
 */
interface LoadContext {
  /** The name of the collection, eg `posts`. */
  collection: string;
  /** Whether content is built for the Vite dev server or `tomekit watch`, as opposed to a build. */
  dev: boolean;
  /** The project root, as an absolute path. */
  root: string;
  /**
   * Reruns `load` in dev, `vite build --watch` and `tomekit watch` when a file
   * matching these globs changes. Patterns are relative to the project root;
   * start one with `!` to leave files out.
   * A `!` pattern only leaves out files from the same call, so loaders that
   * call each other's `load` keep their own globs. Without a call, `load`
   * reruns only when the config changes.
   *
   * @example
   * ```ts
   * const tags: Loader = {
   *   load: async ({ root, watch }) => {
   *     watch("data/tags.txt");
   *     const text = await readFile(path.join(root, "data/tags.txt"), "utf-8");
   *     return { entries: text.split("\n").filter(Boolean).map((slug) => ({ slug })) };
   *   },
   * };
   * ```
   */
  watch: (patterns: Glob | readonly Glob[]) => void;
}

/**
 * A problem a loader found, eg a file whose frontmatter does not parse. tomekit reports it like a schema error.
 *
 * @example
 * ```ts
 * const pages: Loader = {
 *   load: () => ({ entries: [], issues: [{ message: "draft has no title. Add one", slug: "draft" }] }),
 * };
 * // pages.get("draft"): draft has no title. Add one
 * ```
 */
interface LoadIssue {
  /** What went wrong underneath, eg the error `readFile` threw. Becomes the `ContentError`'s `cause`. */
  cause?: unknown;
  /** Starts at 1. */
  column?: number;
  /** The entry's file, relative to the project root. */
  file?: string;
  /** Starts at 1. */
  line?: number;
  /** What went wrong, then what to do, eg `title: expected a string. Add a title`. */
  message: string;
  /** The entry's slug, which names an entry without a `file` and lets a reference to the entry say it has errors. */
  slug?: string;
}

/**
 * What `load` returns.
 *
 * @example
 * ```ts
 * const pages: Loader = {
 *   load: () => ({
 *     entries: [{ slug: "hello" }],
 *     warnings: ["pages: the API is unreachable, so these pages come from the cache"],
 *   }),
 * };
 * ```
 */
interface LoadResult<
  TFile extends FileInfo | undefined = FileInfo | undefined,
> {
  /** In the order `documents()` returns them. */
  entries: readonly Entry<TFile>[];
  /** Entries that could not be loaded. The rest still load. */
  issues?: readonly LoadIssue[];
  /** Printed as they are. Say what happens because of them, eg `directory "x" has no files, so the collection is empty`. */
  warnings?: readonly string[];
}

/**
 * Where a collection's entries come from. {@link directory} reads files;
 * write your own to load entries from code, eg an API.
 *
 * @example
 * ```ts
 * const pages: Loader = {
 *   load: () => ({
 *     entries: [{ body: "# Hello", metadata: { title: "Hello" }, slug: "hello" }],
 *   }),
 * };
 * ```
 */
interface Loader<TFile extends FileInfo | undefined = FileInfo | undefined> {
  /**
   * Runs on every build. In dev, `vite build --watch` and `tomekit watch`, it
   * runs again when the config or a file it watches changes. Throwing fails
   * the whole collection.
   */
  load: (
    context: LoadContext
  ) => LoadResult<TFile> | PromiseLike<LoadResult<TFile>>;
}

/** The second argument to `transform`. */
interface TransformContext<TName extends string = string> {
  /** The name of the collection, eg `posts`. */
  collection: TName;
  /**
   * Whether content is built for the Vite dev server or `tomekit watch`, as opposed to a build.
   *
   * @example
   * ```ts
   * transform: ({ metadata }, { dev, skip }) => (metadata.draft && !dev ? skip("draft") : {})
   * ```
   */
  dev: boolean;
  /**
   * Reads an image's size and format, and gives its URL from your bundler.
   * `path` is relative to the folder of the entry's file, or to the project
   * root for an entry without one. Fails the entry when the file is missing or
   * not an AVIF, GIF, JPEG, PNG, SVG or WebP image, and reruns the transform
   * when it changes.
   *
   * @example
   * ```ts
   * transform: async ({ metadata }, { image }) => ({
   *   metadata: { ...metadata, cover: await image(metadata.cover) },
   * })
   * // posts.get("hello").metadata.cover // { src: "/assets/cover-3f2a.jpg", width: 1200, height: 630, format: "jpg" }
   * ```
   */
  image: (path: string) => Promise<ImageInfo>;
  /**
   * Reads a file, relative to the project root, and reruns the transform when it changes.
   *
   * @example
   * ```ts
   * import path from "node:path";
   *
   * transform: async ({ file }, { readFile }) => ({
   *   metadata: { snippet: await readFile(path.join(path.dirname(file.path), "snippet.ts"), "utf-8") },
   * })
   * ```
   */
  readFile: {
    (path: string): Promise<Uint8Array>;
    (path: string, encoding: "utf-8"): Promise<string>;
  };
  /**
   * Leaves this entry out of the collection. Return its result.
   *
   * @example
   * ```ts
   * transform: ({ metadata }, { skip }) => (metadata.draft ? skip("draft") : {})
   * ```
   */
  skip: (reason?: string) => Skipped;
}

/**
 * What `transform` returns: a new `metadata` and/or `body`. Whatever it leaves
 * out stays as it was.
 */
interface TransformResult {
  /** Replaces the document's body, eg with rendered HTML. */
  body?: unknown;
  /** Replaces the document's metadata, eg to add derived fields. */
  metadata?: object;
}

type TransformOutput = Skipped | TransformResult;

/** One collection: where its entries come from, how to validate them and what to return. */
interface CollectionConfig<
  TSchema extends StandardSchema<object> = StandardSchema<object>,
  TOutput = unknown,
  TFile extends FileInfo | undefined = FileInfo | undefined,
> {
  /** Where the entries come from, eg `directory("content/posts")`. */
  loader: Loader<TFile>;
  /** Validates each entry's metadata, and must produce an object. A file without frontmatter is validated as `{}`. */
  schema: TSchema;
  /**
   * Changes each document at build time. Return a new `metadata` and/or
   * `body`, and their types become the document's. Return data only: plain
   * objects, arrays, primitives, `Date`, `Map`, `Set`, `URL` or `RegExp`.
   *
   * @example
   * ```ts
   * transform: ({ body, metadata, slug }) => ({
   *   body: marked.parse(body, { async: false }),
   *   metadata: { ...metadata, url: `/posts/${slug}` },
   * })
   * ```
   */
  // `PromiseLike`, not `Promise`: it still allows async transforms, and only adds `then` to the editor's suggestions for the returned object.
  // A method, not a function property: methods are checked bivariantly, so a config with files still fits `CollectionConfig`.
  transform?(
    source: Source<InferOutput<TSchema>, TFile>,
    context: TransformContext
  ): TOutput | PromiseLike<TOutput>;
}

/** A tomekit config, as returned by {@link defineConfig}. */
interface Config<
  TCollections extends Record<string, CollectionConfig> = Record<
    string,
    CollectionConfig
  >,
  TReferences = Readonly<Record<string, Readonly<Record<string, string>>>>,
> {
  /** Keyed by collection name, which is also the name each collection is imported by, eg `import { posts } from "tomekit/content"`. */
  collections: TCollections;
  /**
   * Metadata fields that hold slugs of another collection, keyed by collection
   * name and then by key path. A slug that no document has fails the build,
   * and the field is typed as that collection's slugs.
   *
   * @example
   * ```ts
   * references: {
   *   posts: { author: "authors", "sections.author": "authors" },
   * }
   * // authors.get(post.metadata.author).metadata.name
   * ```
   */
  references?: TReferences;
  /**
   * Metadata fields whose values no two documents in a collection may share,
   * keyed by collection name and listed as key paths.
   *
   * @example
   * ```ts
   * unique: {
   *   posts: ["permalink", "aliases"],
   * }
   * // content/posts/copy.md:2:1: permalink: "/about" is already used by content/posts/about.md. Change one of them
   * ```
   */
  unique?: Readonly<Record<string, readonly string[]>>;
}

// Values a transform can return that must keep their own type, not be flattened.
type BuiltIn =
  | Date
  | readonly unknown[]
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | RegExp
  | { readonly [Symbol.toStringTag]: string };

type PrettifyIfPlainObject<TValue> = TValue extends object
  ? TValue extends BuiltIn
    ? TValue
    : Prettify<TValue>
  : TValue;

// `unknown` when a config has no transform; the whole `TransformOutput` when inference fell back to the constraint.
type IsUntransformed<TOutput> = unknown extends TOutput
  ? true
  : [TransformOutput] extends [TOutput]
    ? true
    : false;

// A module body is written into the document as its path.
type BodyOf<TBody> =
  TBody extends FileModule<infer TExports> ? Module<TExports> : TBody;

// Distributes, so a transform that returns different shapes gives a union of documents.
type DocumentFrom<TMetadata, TResult, TFile> = TResult extends unknown
  ? {
      body: TResult extends { body: infer TBody } ? BodyOf<TBody> : string;
      file: TFile;
      metadata: TResult extends { metadata: infer TNewMetadata }
        ? PrettifyIfPlainObject<TNewMetadata>
        : TMetadata;
      slug: string;
    }
  : never;

/**
 * The document type of a collection config, for the generated types in
 * `.tomekit`. Users read `DocumentOf` from `tomekit/content`.
 *
 * @internal
 */
type InferDocument<TCollection> =
  TCollection extends CollectionConfig<
    infer TSchema,
    infer TOutput,
    infer TFile
  >
    ? DocumentFrom<
        InferOutput<TSchema>,
        IsUntransformed<TOutput> extends true
          ? Record<never, never>
          : Exclude<Awaited<TOutput>, Skipped>,
        TFile
      >
    : never;

type ItemOf<TValue> = TValue extends readonly (infer TItem)[]
  ? ItemOf<TItem>
  : TValue;

// Deep enough for real metadata; the limit keeps recursive types, eg ASTs, from expanding forever.
type KeyPathDepth = 5;

/** A dot-separated key path, eg `sections.author`, to `TValue`s or arrays of them in metadata. */
// A key that contains a dot is left out, since its path would read as two keys.
type KeyPath<
  TMetadata,
  TValue,
  TDepth extends readonly 0[] = [],
> = TDepth["length"] extends KeyPathDepth
  ? never
  : TMetadata extends object
    ? {
        [TKey in keyof TMetadata & string]-?: TKey extends `${string}.${string}`
          ? never
          : | ([Extract<ItemOf<NonNullable<TMetadata[TKey]>>, TValue>] extends [
                never,
              ]
                ? never
                : TKey)
            | `${TKey}.${KeyPath<
                Exclude<
                  Extract<ItemOf<NonNullable<TMetadata[TKey]>>, object>,
                  BuiltIn | URL
                >,
                TValue,
                [...TDepth, 0]
              >}`;
      }[keyof TMetadata & string]
    : never;

// TypeScript finds the `toString` every object inherits when an option leaves out an optional key of that name, so the key accepts it too.
type Inherited<TKey> = (typeof Object.prototype)[TKey &
  keyof typeof Object.prototype];

// With no paths, a mapped type is `{}`, which accepts any key; an index signature rejects each one with a message.
type ReferencePaths<TMetadata, TName extends string> = [
  KeyPath<TMetadata, string>,
] extends [never]
  ? Readonly<
      Record<string, "this collection has no string fields to reference">
    >
  : {
      readonly [TPath in KeyPath<TMetadata, string>]?: Inherited<TPath> | TName;
    };

// A constraint rejects unknown keys only when no key is known, so each one is checked here too.
type UnknownKeys<TOption, TSchemas> = Record<
  Exclude<keyof TOption, keyof TSchemas>,
  "there is no collection with this name"
>;

type UniquePaths<TMetadata> = [KeyPath<TMetadata, number | string>] extends [
  never,
]
  ? readonly "this collection has no string or number fields to make unique"[]
  : readonly KeyPath<TMetadata, number | string>[];

// A brand adds a key to an array, and a mapped type turns an array with extra keys into a plain object.
type UnbrandedKey = keyof unknown[] | `${number}`;

// Replaces the strings in a value, and in its arrays, with `TSlug`.
type Slugged<TValue, TSlug> = TValue extends string
  ? TSlug
  : TValue extends readonly unknown[]
    ? keyof TValue extends UnbrandedKey
      ? { [TKey in keyof TValue]: Slugged<TValue[TKey], TSlug> }
      : TValue extends unknown[]
        ? Slugged<TValue[number], TSlug>[]
        : readonly Slugged<TValue[number], TSlug>[]
    : TValue;

type NestedReferences<TReferences, TKey> = {
  [
    TPath in keyof TReferences as TPath extends `${TKey & string}.${infer TRest}`
      ? TRest
      : never
  ]: TReferences[TPath];
};

type Referenced<TValue, TReferences, TSlugs> = [keyof TReferences] extends [
  never,
]
  ? TValue
  : TValue extends readonly unknown[]
    ? keyof TValue extends UnbrandedKey
      ? {
          [TKey in keyof TValue]: Referenced<TValue[TKey], TReferences, TSlugs>;
        }
      : TValue extends unknown[]
        ? Referenced<TValue[number], TReferences, TSlugs>[]
        : readonly Referenced<TValue[number], TReferences, TSlugs>[]
    : TValue extends BuiltIn | URL
      ? TValue
      : TValue extends object
        ? {
            [TKey in keyof TValue]: Referenced<
              TKey extends keyof TReferences
                ? Slugged<
                    TValue[TKey],
                    TSlugs[TReferences[TKey] & keyof TSlugs]
                  >
                : TValue[TKey],
              NestedReferences<TReferences, TKey>,
              TSlugs
            >;
          }
        : TValue;

/**
 * Types a document's referenced metadata fields as the slugs of the
 * collections they point at, for the generated types in `.tomekit`.
 *
 * @internal
 */
type WithReferences<TDocument, TReferences, TSlugs> = [
  keyof TReferences,
] extends [never]
  ? TDocument
  : TDocument extends { metadata: infer TMetadata }
    ? Prettify<
        Omit<TDocument, "metadata"> & {
          metadata: Referenced<TMetadata, TReferences, TSlugs>;
        }
      >
    : TDocument;

/**
 * Narrows a document's `slug` to the slugs that exist, for the generated
 * types in `.tomekit`.
 *
 * @internal
 */
type WithSlug<TDocument, TSlug extends string> = TDocument extends {
  slug: string;
}
  ? Prettify<Omit<TDocument, "slug"> & { slug: TSlug }>
  : TDocument;

/**
 * `unknown` for a schema that produces an object; otherwise a message, which
 * TypeScript shows as the type the schema is not assignable to.
 *
 * @internal
 */
type ObjectSchema<TSchema> =
  TSchema extends StandardSchema<object>
    ? unknown
    : "schema must produce an object, eg z.strictObject({ title: z.string() })";

/**
 * Defines a collection outside the config, eg in its own file, with
 * `transform` typed from its schema.
 *
 * @example
 * ```ts
 * export const posts = defineCollection({
 *   loader: directory("content/posts"),
 *   schema: z.strictObject({ title: z.string() }),
 * });
 *
 * export default defineConfig({ collections: { posts } });
 * ```
 */
function defineCollection<
  TSchema extends StandardSchema,
  TOutput extends TransformOutput = TransformOutput,
  TFile extends FileInfo | undefined = FileInfo | undefined,
>(
  collection: Omit<
    CollectionConfig<Extract<TSchema, StandardSchema<object>>, TOutput, TFile>,
    "schema"
  > & { schema: TSchema & ObjectSchema<TSchema> }
): CollectionConfig<Extract<TSchema, StandardSchema<object>>, TOutput, TFile>;
function defineCollection(collection: CollectionConfig): CollectionConfig {
  return collection;
}

/**
 * Defines a loader outside a collection, eg one several collections share,
 * with its file type inferred from the entries it returns.
 *
 * @example
 * ```ts
 * export const pages = defineLoader({
 *   load: () => ({ entries: [{ body: "# Hello", slug: "hello" }] }),
 * });
 *
 * export default defineConfig({
 *   collections: { pages: { loader: pages, schema: z.strictObject({}) } },
 * });
 * ```
 */
// Defaults to `undefined`, so a loader whose entries set no `file` gives documents without one.
function defineLoader<TFile extends FileInfo | undefined = undefined>(
  loader: Loader<TFile>
): Loader<TFile> {
  return loader;
}

// A file type inferred from a loader, or `FileInfo | undefined` when nothing could be inferred, eg from an inline `load`.
type FileOf<TFile> = unknown extends TFile
  ? FileInfo | undefined
  : Extract<TFile, FileInfo | undefined>;

type InferredCollections<
  TSchemas extends Record<string, StandardSchema>,
  TOutputs extends { [TName in keyof TSchemas]: unknown },
  TFiles extends { [TName in keyof TSchemas]: unknown },
> = {
  [TName in keyof TSchemas]: CollectionConfig<
    Extract<TSchemas[TName], StandardSchema<object>>,
    Awaited<TOutputs[TName]>,
    FileOf<TFiles[TName]>
  >;
};

/**
 * Defines the collections tomekit loads. Use it as the default export of
 * `tomekit.config.ts`.
 *
 * @example
 * ```ts
 * export default defineConfig({
 *   collections: {
 *     posts: {
 *       loader: directory("content/posts"),
 *       schema: z.strictObject({ title: z.string(), date: z.coerce.date() }),
 *     },
 *   },
 * });
 * ```
 */
// Two mapped types so schemas are inferred before each `transform` is
// contextually typed; one mapped type loses the output types. `TSchemas` is
// unconstrained and `schema` checked on its own, so a schema that does not
// produce an object is reported on `schema` instead of breaking inference.
function defineConfig<
  TSchemas extends Record<string, StandardSchema>,
  // Unconstrained: a constraint here makes inference fall back to it and lose each transform's output type.
  TOutputs extends { [TName in keyof TSchemas]: unknown },
  TFiles extends { [TName in keyof TSchemas]: unknown },
  // Top level, not on each collection: checking paths and names there loses each transform's output type.
  const TReferences extends {
    readonly [TName in keyof TSchemas]?:
      | Inherited<TName>
      | ReferencePaths<InferOutput<TSchemas[TName]>, keyof TSchemas & string>;
  } = Record<never, never>,
  const TUnique extends {
    readonly [TName in keyof TSchemas]?:
      | Inherited<TName>
      | UniquePaths<InferOutput<TSchemas[TName]>>;
  } = Record<never, never>,
>(config: {
  collections: {
    [TName in keyof TSchemas]: {
      /** Validates each entry's metadata, and must produce an object. A file without frontmatter is validated as `{}`. */
      schema: TSchemas[TName] & ObjectSchema<TSchemas[TName]>;
    };
  } & {
    [TName in keyof TFiles]: {
      /** Where the entries come from, eg `directory("content/posts")`. */
      loader: Loader<FileOf<TFiles[TName]>>;
    };
  } & {
    [TName in keyof TOutputs]: {
      /** Changes each document at build time. Return a new `metadata` and/or `body`, and their types become the document's. */
      transform?: (
        source: Source<
          InferOutput<TSchemas[TName & keyof TSchemas]>,
          FileOf<TFiles[TName & keyof TFiles]>
        >,
        context: TransformContext<TName & string>
      ) => TOutputs[TName];
    };
  };
  /** Metadata fields that hold slugs of another collection, eg `{ posts: { author: "authors" } }`. A slug that no document has fails the build. */
  references?: TReferences & UnknownKeys<TReferences, TSchemas>;
  /** Metadata fields whose values no two documents in a collection may share, eg `{ posts: ["permalink"] }`. A repeated value fails the build. */
  unique?: TUnique & UnknownKeys<TUnique, TSchemas>;
}): Config<InferredCollections<TSchemas, TOutputs, TFiles>, TReferences>;
// Loose on purpose: the parameter's `schema` intersection never matches the inferred return type.
function defineConfig(config: Config): Config {
  return config;
}

export {
  type CollectionConfig,
  type Config,
  defineCollection,
  defineConfig,
  defineLoader,
  type Entry,
  type FileInfo,
  type InferDocument,
  type LoadContext,
  type Loader,
  type LoadIssue,
  type LoadResult,
  type Source,
  type StandardSchema,
  type TransformContext,
  type TransformResult,
  type WithReferences,
  type WithSlug,
};

export { directory, type DirectoryOptions } from "./directory";

export { file, type FileOptions } from "./file";

export type { ImageInfo } from "./image";

export {
  type FileModule,
  fileModule,
  type Module,
  textModule,
  valueModule,
} from "./module";

export type { Collection, LookupKey } from "./query";

export type { Skipped } from "./skipped";

export {
  BrokenContentError,
  ConfigError,
  ConfigLoadError,
  ContentError,
  DuplicateCachedPluginError,
  InvalidConfigError,
  InvalidModuleExtensionError,
  MisplacedModuleError,
  MissingDefaultExportError,
  MissingFileError,
  MissingImageError,
  MissingModuleError,
  MissingPluginError,
  PluginError,
  PluginNotReadyError,
  TomekitError,
  TransformError,
  TransformMetadataError,
  TransformResultError,
  UncacheablePluginError,
  UnknownTransformFieldError,
  UnserializableInstanceError,
  UnserializableValueError,
  UnsupportedImageError,
} from "./errors";

export type { ContentSubject, Issue } from "./errors";
