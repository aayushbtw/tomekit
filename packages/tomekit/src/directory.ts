import type { Dirent } from "node:fs";
import { glob, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { Entry, FileInfo, Loader, LoadIssue } from "./index";
import { isString } from "./kind";
import { formatOf, parse, pathSlug } from "./parse";
import type { LocatedEntry } from "./parse";
import { isProfiled, PROFILE, timed } from "./profile";
import type { PhaseRecorder } from "./profile";

const DEFAULT_FILES = "**/*.md";

/**
 * Marks a `load` that returns a new entry object whenever an entry's content
 * changes and never changes one it returned. Symbol.for, since the config's
 * copy of tomekit, which runs `directory()`, differs from the builder's.
 */
const STABLE_ENTRIES = Symbol.for("tomekit.stableEntries");

function hasStableEntries(load: Loader["load"]): boolean {
  return STABLE_ENTRIES in load;
}

/** Marks a `load` that reads only files under the folders it watches, so a snapshot of its build can replay. */
const REPLAYABLE = Symbol.for("tomekit.replayable");

function isReplayable(load: Loader["load"]): boolean {
  return REPLAYABLE in load;
}

const REBUILDS = Symbol.for("tomekit.rebuilds");

/** `..`, or an absolute path at the start of the pattern or of a brace or extglob alternative, which `glob` reads outside the folder while `watch` joins it onto the folder. */
const LEAVES_FOLDER = /\.\.|(?:^!?|[{,(|])(?:[/\\]|[a-z]:)/iu;

const GLOB_ESCAPE = /\[(?:(?<character>[*?[(])|\$(?<brace>\{)|"(?<bang>!))\]/gu;

/** Braces expand before classes are read unless `$` comes first, and `[!` negates. */
const CLASS_ESCAPES = new Map([
  ["!", '["!]'],
  ["{", "[${]"],
]);

/** A glob that matches only `literal`. Not `\\`, which `matchesGlob` reads as `/`. */
function escapeGlob(literal: string): string {
  return literal.replaceAll(
    /[!*?[({]/gu,
    (character) => CLASS_ESCAPES.get(character) ?? `[${character}]`
  );
}

/**
 * A glob pattern. Suggests common ones and accepts any string.
 *
 * @internal
 */
type Glob =
  | "**/*.md"
  | "**/*.mdx"
  | "**/*.yaml"
  | "**/*.json"
  | "*.md"
  | (string & Record<never, never>);

/**
 * Options for {@link directory}.
 *
 * @example
 * ```ts
 * directory("content/posts", { files: ["**\/*.md", "**\/*.mdx", "!drafts/**"] })
 * ```
 */
interface DirectoryOptions {
  /**
   * Glob patterns, relative to the directory, of files to load. A pattern
   * starting with `!` leaves out files the others match, eg `"!drafts/**"`.
   *
   * @default "**\/*.md"
   */
  files?: Glob | readonly Glob[];
  /**
   * Makes the slug of each file without a `slug` key, from its path inside
   * the directory.
   *
   * @default the path without its extension, eg `guides/setup`
   *
   * @example
   * ```ts
   * directory("content/docs", { slug: (file) => file.replace(/\.md$/u, "").replace(/\/index$/u, "") })
   * // guides/index.md → "guides"
   * ```
   */
  slug?: (file: string) => string;
}

function isMissing(cause: unknown): boolean {
  return (
    cause instanceof Error &&
    "code" in cause &&
    (cause.code === "ENOENT" || cause.code === "ENOTDIR")
  );
}

/** Why `folder` can't be loaded, or `undefined` when it is a directory. */
async function folderIssue(
  folder: string,
  absolute: string
): Promise<LoadIssue | undefined> {
  try {
    const stats = await stat(absolute);

    return stats.isDirectory()
      ? undefined
      : {
          message: `"${folder}" is a file, not a directory. Pass the folder that holds it, eg \`directory(${JSON.stringify(path.posix.dirname(folder))})\``,
        };
  } catch (error) {
    return isMissing(error)
      ? {
          message: `directory "${folder}" does not exist. Create it, or fix the path passed to \`directory()\``,
        }
      : {
          cause: error,
          message: `directory "${folder}" can't be read: ${error instanceof Error ? error.message : String(error)}`,
        };
  }
}

/** A file's entry as `parse` returned it, or why it couldn't be read. */
interface FileResult {
  entry: LocatedEntry | undefined;
  /** Relative to the root. */
  filePath: string;
  issues: LoadIssue[];
}

interface Match {
  file: string;
  match: Dirent;
}

const EXTENSION_GLOB = /^\*\*\/\*(?<ending>\.[\w.-]+)$/u;

// Node's glob ignores case on macOS and Windows. Windows always uses that glob, so only macOS is checked here.
const IGNORES_CASE = process.platform === "darwin";

const [NODE_MAJOR = 0, NODE_MINOR = 0] = process.versions.node
  .split(".")
  .map(Number);

// Node's glob entered some symlinked folders before 24.22, which the walk doesn't. Drop once `engines` is >=24.22.
const GLOB_SKIPS_LINKED_FOLDERS =
  NODE_MAJOR >= 26 || (NODE_MAJOR === 24 && NODE_MINOR >= 22);

function endingsOf(include: readonly string[]): string[] | undefined {
  const endings = include.map(
    (pattern) => EXTENSION_GLOB.exec(pattern)?.groups?.ending
  );

  return endings.length > 0 && endings.every(isString)
    ? endings.map((ending) => (IGNORES_CASE ? ending.toLowerCase() : ending))
    : undefined;
}

/** What `fs.glob` matches for `**\/*<ending>`: it skips dot names and doesn't enter symlinked folders. */
async function walk(
  absolute: string,
  endings: readonly string[]
): Promise<Match[]> {
  const matches: Match[] = [];

  async function visit(folder: string): Promise<void> {
    let entries: Dirent[];

    try {
      entries = await readdir(`${absolute}/${folder}`, { withFileTypes: true });
    } catch {
      // Like `fs.glob`, which skips a folder it can't read.
      return;
    }

    const below: Promise<void>[] = [];

    for (const match of entries) {
      const { name } = match;

      if (name.startsWith(".")) {
        continue;
      }

      if (match.isDirectory()) {
        below.push(visit(`${folder}${name}/`));
      } else if (
        endings.some((ending) =>
          (IGNORES_CASE ? name.toLowerCase() : name).endsWith(ending)
        )
      ) {
        matches.push({ file: folder + name, match });
      }
    }

    await Promise.all(below);
  }

  await visit("");

  return matches;
}

/** A segment that starts with `.`, which `**` and `*` never match. */
const DOT_SEGMENT = /(?:^|\/)\./u;

const DOT_FOLDER = /(?:^|[\\/])\.(?!\.[\\/])[^\\/]*[\\/]/u;

/** Braces, `\` and `..`, which segments can't split. */
const UNSPLITTABLE = /[{\\]|\.\./u;

function segmentsMatch(
  names: readonly string[],
  segments: readonly string[]
): boolean {
  const [name, ...below] = names;
  const [segment, ...rest] = segments;

  if (segment === undefined) {
    return name === undefined;
  }

  if (segment === "**") {
    return (
      segmentsMatch(names, rest) ||
      (name !== undefined &&
        !name.startsWith(".") &&
        segmentsMatch(below, segments))
    );
  }

  return (
    name !== undefined &&
    path.matchesGlob(name, segment) &&
    segmentsMatch(below, rest)
  );
}

/** Whether `fs.glob` matched `file` only by taking `**` through a dot folder, eg `sub/.e/.d.md` for `**\/.*`. */
function crossesDotFolder(
  absolute: string,
  file: string,
  pattern: string
): boolean {
  if (!DOT_FOLDER.test(file) || UNSPLITTABLE.test(pattern)) {
    return false;
  }

  const relative = path.relative(absolute, path.resolve(absolute, pattern));

  const segments = relative.split(path.sep);

  // An absolute pattern whose wildcard stands for a folder above this one, eg `/site/con*/.hid/*.md`.
  if (segments[0] === "..") {
    return false;
  }

  // Not `matchesGlob` on the whole path, which misses `.hid/.a.md` for `**/.hid/**/.*`.
  return !segmentsMatch(file.split(path.sep), segments);
}

/**
 * `!` patterns are checked with `matchesGlob` on each match. A string
 * `exclude` also drops a folder it matches, so `!drafts` would drop
 * `drafts/a.md`, and `fs.glob` never calls a function `exclude` on a match of
 * literal segments, eg `.hid/a.md`.
 */
async function globbed(
  absolute: string,
  include: readonly string[],
  exclude: readonly string[]
): Promise<Match[]> {
  // `folder/**` leaves out every name in the folder but dot names, so `glob` skips the folder unless an include can name a dot name.
  const folders = include.some((pattern) => DOT_SEGMENT.test(pattern))
    ? []
    : exclude.flatMap((pattern) =>
        pattern.endsWith("/**") ? [pattern.slice(0, -"/**".length)] : []
      );

  // Once per folder: `path.relative` on each match cost more than the glob.
  const prefixes = new Map<string, string>();

  function relative({ name, parentPath }: Dirent): string {
    const cached = prefixes.get(parentPath);

    if (cached !== undefined) {
      return cached + name;
    }

    const folder = path.relative(absolute, path.resolve(absolute, parentPath));
    const prefix = folder === "" ? "" : folder + path.sep;

    prefixes.set(parentPath, prefix);

    return prefix + name;
  }

  const matches = new Map<string, Match>();

  // One `glob` per pattern: given several at once, Node drops some matches depending on their order.
  await Promise.all(
    include.map(async (pattern) => {
      for await (const match of glob(pattern, {
        cwd: absolute,
        exclude: (entry) =>
          entry.isDirectory() &&
          folders.some((folder) => path.matchesGlob(relative(entry), folder)),
        withFileTypes: true,
      })) {
        const file = relative(match);

        if (
          !crossesDotFolder(absolute, file, pattern) &&
          !exclude.some((excluded) => path.matchesGlob(file, excluded))
        ) {
          matches.set(file, { file, match });
        }
      }
    })
  );

  return [...matches.values()];
}

async function filesIn(
  absolute: string,
  include: readonly string[],
  exclude: readonly string[] = []
): Promise<string[]> {
  // The walk builds `/` paths and has no `!` patterns.
  const endings =
    process.platform === "win32" ||
    exclude.length > 0 ||
    !GLOB_SKIPS_LINKED_FOLDERS
      ? undefined
      : endingsOf(include);

  const matches =
    endings === undefined
      ? await globbed(absolute, include, exclude)
      : await walk(absolute, endings);

  // Globs match folders too, eg `archive.md/`.
  const found = await Promise.all(
    matches.map(async ({ file, match }) => {
      if (!match.isSymbolicLink()) {
        return match.isFile() ? [file] : [];
      }

      try {
        const stats = await stat(path.join(absolute, file));

        return stats.isFile() ? [file] : [];
      } catch {
        return [file];
      }
    })
  );

  return found.flat().toSorted();
}

/** `undefined` when it can't be stat'ed, so reading it reports why. */
async function versionOf(file: string): Promise<string | undefined> {
  try {
    const stats = await stat(file, { bigint: true });

    // ctime too: it changes on every write, even one that keeps the mtime.
    return `${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
  } catch {
    return undefined;
  }
}

interface FoundFile {
  absolute: string;
  file: string;
  filePath: string;
}

/** What `path.join` and `path.relative` give for each file, with those calls made once per folder. */
function foundFiles(
  absolute: string,
  root: string,
  files: readonly string[]
): FoundFile[] {
  const folder = absolute.endsWith(path.sep) ? absolute : absolute + path.sep;
  const relative = path.relative(root, absolute);

  const prefix =
    relative === "" || relative.endsWith(path.sep)
      ? relative
      : relative + path.sep;

  return files.map((file) => ({
    absolute: folder + file,
    file,
    // A folder outside the root can hold the root, where `path.relative` drops the `../`.
    filePath: relative.startsWith("..")
      ? path.relative(root, folder + file)
      : prefix + file,
  }));
}

/** The slug the path gives, so a reference to a file without an entry can say it has errors. */
function slugOfBroken(
  file: string,
  slugOf: ((file: string) => string) | undefined
): string | undefined {
  try {
    return pathSlug(file, slugOf).slug;
  } catch {
    // The file's own problem is already reported, and `slugOf` throwing must not replace it.
    return undefined;
  }
}

async function read(
  { absolute, file, filePath }: FoundFile,
  slug: ((file: string) => string) | undefined,
  profile?: PhaseRecorder
): Promise<FileResult> {
  const format = formatOf(file);

  if (format === undefined) {
    return {
      entry: undefined,
      filePath,
      issues: [
        {
          message: `\`directory()\` reads Markdown (.md, .markdown, .mdx) and data files (.yaml, .yml, .json), not "${path.basename(file)}". Leave it out with a \`!\` pattern in \`files\``,
        },
      ],
    };
  }

  try {
    const text = await readFile(absolute, "utf-8");

    const parsed = timed(profile, "parse", () =>
      parse({ file, filePath, format, slug, text })
    );

    profile?.run("parse");

    if (parsed.entry === undefined) {
      const broken = slugOfBroken(file, slug);

      return {
        entry: undefined,
        filePath,
        issues: parsed.issues.map((issue) => ({ ...issue, slug: broken })),
      };
    }

    return { filePath, ...parsed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    return {
      entry: undefined,
      filePath,
      issues: [{ cause: error, message, slug: slugOfBroken(file, slug) }],
    };
  }
}

/**
 * Each file's last result, reused while its size and times are unchanged, so
 * an edit in dev reads and parses only the files that changed.
 */
class ParseCache {
  readonly #slug: ((file: string) => string) | undefined;
  #results = new Map<string, { result: FileResult; version: string }>();

  constructor(slug: ((file: string) => string) | undefined) {
    this.#slug = slug;
  }

  async results(
    root: string,
    files: readonly FoundFile[],
    profile?: PhaseRecorder
  ): Promise<FileResult[]> {
    const next = new Map<string, { result: FileResult; version: string }>();

    const results = await Promise.all(
      files.map(async (file) => {
        const version = await versionOf(file.absolute);

        // With the root, since one loader can load from several roots and `filePath` is relative to it.
        const key = `${root}\0${file.absolute}`;
        const cached = this.#results.get(key);

        if (version !== undefined && cached?.version === version) {
          next.set(key, cached);
          profile?.reuse("parse");

          return cached.result;
        }

        const result = await read(file, this.#slug, profile);

        // A read error is not cached, so the next load tries again.
        if (version !== undefined && result.entry !== undefined) {
          next.set(key, { result, version });
        }

        return result;
      })
    );

    this.#results = next;

    return results;
  }
}

/**
 * Loads each file in a directory as an entry: a Markdown file's frontmatter
 * is the metadata and the rest is the body, and a YAML or JSON file is all
 * metadata.
 *
 * @remarks
 * The slug is the metadata's `slug`, or the file's path inside the directory
 * without the extension, eg `guides/setup`.
 *
 * @param folder - Relative to the project root, eg `content/posts`.
 *
 * @example
 * ```ts
 * posts: {
 *   loader: directory("content/posts", { files: ["**\/*.md", "!drafts/**"] }),
 *   schema: z.strictObject({ title: z.string() }),
 * }
 * ```
 */
function directory(
  folder: string,
  { files = DEFAULT_FILES, slug }: DirectoryOptions = {}
): Loader<FileInfo> {
  const patterns = [files].flat();
  const includes = patterns.filter((pattern) => !pattern.startsWith("!"));

  // Matched apart from the includes, so they only take away from what the others match, whatever their order.
  const excludes = patterns.flatMap((pattern) =>
    pattern.startsWith("!") ? [pattern.slice(1)] : []
  );

  const cache = new ParseCache(slug);

  const loader: Loader<FileInfo> = {
    async load(context) {
      const { collection, root, watch } = context;
      const profile = isProfiled(context) ? context[PROFILE] : undefined;

      const base = escapeGlob(folder);

      // Before any early return, so creating a missing folder still reruns `load`.
      watch(
        patterns.map((pattern) =>
          pattern.startsWith("!")
            ? `!${path.posix.join(base, pattern.slice(1))}`
            : path.posix.join(base, pattern)
        )
      );

      const absolute = path.resolve(root, folder);

      const issue = await folderIssue(folder, absolute);

      if (issue !== undefined) {
        return { entries: [], issues: [issue] };
      }

      const found = await filesIn(absolute, includes, excludes);

      if (found.length === 0) {
        // Node's glob skips dotfiles, so a folder holding only `.gitkeep` counts as empty.
        const { length: others } = await filesIn(absolute, ["**/*"]);

        return {
          entries: [],
          warnings: [
            others === 0
              ? `${collection}: directory "${folder}" has no files, so the collection is empty`
              : `${collection}: no files in "${folder}" match ${JSON.stringify(files)}, but it has ${others} other ${others === 1 ? "file" : "files"}, so the collection is empty`,
          ],
        };
      }

      const located = foundFiles(absolute, root, found);

      const results =
        REBUILDS in context
          ? await cache.results(root, located, profile)
          : await Promise.all(
              located.map(async (file) => await read(file, slug, profile))
            );

      const entries: Entry<FileInfo>[] = [];
      const issues: LoadIssue[] = [];

      for (const result of results) {
        if (result.entry !== undefined) {
          entries.push(result.entry);
        }

        issues.push(
          ...result.issues.map((fileIssue) => ({
            ...fileIssue,
            file: result.filePath,
          }))
        );
      }

      return { entries, issues };
    },
  };

  markBuiltIn(loader.load, patterns);

  return loader;
}

/** Marks a built-in loader's `load`, which reads only files under `patterns`, relative to its folder or the root. */
function markBuiltIn(load: Loader["load"], patterns: readonly string[]): void {
  // On `load`, not the loader, so a wrapper that replaces `load` drops it; not enumerable, so copying `load`'s properties drops it too.
  Object.defineProperty(load, STABLE_ENTRIES, { value: true });

  if (!patterns.some((pattern) => LEAVES_FOLDER.test(pattern))) {
    Object.defineProperty(load, REPLAYABLE, { value: true });
  }
}

export {
  directory,
  type DirectoryOptions,
  escapeGlob,
  type Glob,
  GLOB_ESCAPE,
  hasStableEntries,
  isMissing,
  isReplayable,
  markBuiltIn,
  REBUILDS,
};
