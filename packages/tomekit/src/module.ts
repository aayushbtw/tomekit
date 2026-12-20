import { InvalidModuleExtensionError } from "./errors";
import { isObject } from "./kind";

// From the registry, because the config imports the module helpers through Vite's module runner, a different copy of this module.
const MODULE = Symbol.for("tomekit.module");

const EXTENSION = /^[a-z\d]+$/iu;

declare const EXPORTS: unique symbol;

/**
 * A document's body when it is a module: the module's file, relative to the
 * project root. Pass it to `importModule` from `tomekit/content-modules` to
 * get the module's exports.
 *
 * @example
 * ```ts
 * import { posts } from "tomekit/content";
 * import { importModule } from "tomekit/content-modules";
 *
 * const { default: Content } = await importModule(posts.get("hello-world").body);
 * ```
 */
// A string at runtime, so a document stays plain data that crosses a server function or loader.
type Module<TExports = unknown> = string & { readonly [EXPORTS]: TExports };

type ModuleSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "text"; readonly extension: string; readonly text: string }
  | { readonly kind: "value"; readonly value: unknown };

/**
 * A file, returned from `transform` as the body, that pages import on demand
 * through `importModule`. Create one with {@link fileModule},
 * {@link valueModule} or {@link textModule}.
 */
// Only a symbol key, like `Skipped`, so no plain object matches it by shape.
interface FileModule<TExports = unknown> {
  readonly [EXPORTS]?: TExports;
  readonly [MODULE]: ModuleSource;
}

/**
 * Makes a file the document's body, compiled by your bundler and imported
 * only by the pages that render it, eg an MDX file with `@mdx-js/rollup`.
 * The type parameter is what the file exports.
 *
 * @param path - Relative to the project root, eg `file.path`.
 *
 * @example
 * ```ts
 * import type { MDXModule } from "mdx/types";
 *
 * transform: ({ file }) => ({ body: fileModule<MDXModule>(file.path) })
 * ```
 */
function fileModule<TExports>(path: string): FileModule<TExports> {
  return { [MODULE]: { kind: "file", path } };
}

/**
 * Makes a value the document's body as its own module's default export, so
 * only the pages that render it load it, eg Markdown rendered to HTML. It
 * holds the same values `transform` can return.
 *
 * @example
 * ```ts
 * import { marked } from "marked";
 *
 * transform: ({ body }) => ({ body: valueModule(marked.parse(body, { async: false })) })
 * // const { default: html } = await importModule(post.body);
 * ```
 */
function valueModule<TValue>(value: TValue): FileModule<{ default: TValue }> {
  return { [MODULE]: { kind: "value", value } };
}

/**
 * Makes text the document's body as a file with this extension, compiled by
 * your bundler like a file on disk, eg MDX from a CMS with `@mdx-js/rollup`.
 * The type parameter is what the compiled file exports.
 *
 * @param extension - Without the dot, eg `"mdx"`.
 *
 * @example
 * ```ts
 * import type { MDXModule } from "mdx/types";
 *
 * transform: ({ body }) => ({ body: textModule<MDXModule>(body, "mdx") })
 * ```
 */
function textModule<TExports>(
  text: string,
  extension: string
): FileModule<TExports> {
  if (!EXTENSION.test(extension)) {
    throw new InvalidModuleExtensionError(extension);
  }

  return { [MODULE]: { extension, kind: "text", text } };
}

function isFileModule(value: unknown): value is FileModule {
  return isObject(value) && MODULE in value;
}

function moduleSourceOf(module: FileModule): ModuleSource {
  return module[MODULE];
}

export {
  type FileModule,
  fileModule,
  isFileModule,
  type Module,
  moduleSourceOf,
  textModule,
  valueModule,
};
