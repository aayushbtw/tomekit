import { readFile } from "node:fs/promises";
import path from "node:path";

import { escapeGlob, isMissing, markBuiltIn } from "./directory";
import type { FileInfo, Loader, LoadIssue, LoadResult } from "./index";
import { formatOf, parse, parseEntries } from "./parse";

/**
 * Options for {@link file}.
 *
 * @example
 * ```ts
 * file("data/site.yaml", { single: true })
 * ```
 */
interface FileOptions {
  /**
   * Loads the whole file as one entry. Its slug is the file's `slug` key, or
   * the file name without the extension.
   *
   * @default false
   *
   * @example
   * ```ts
   * site: { loader: file("data/site.yaml", { single: true }), schema: z.strictObject({ title: z.string() }) }
   * // site.get("site").metadata.title
   * ```
   */
  single?: boolean;
}

function readIssue(filePath: string, cause: unknown): LoadIssue {
  if (isMissing(cause)) {
    return {
      message: `file "${filePath}" does not exist. Create it, or fix the path passed to \`file()\``,
    };
  }

  if (cause instanceof Error && "code" in cause && cause.code === "EISDIR") {
    return {
      message: `"${filePath}" is a directory, not a file. Load each file in it with \`directory(${JSON.stringify(filePath)})\``,
    };
  }

  return {
    cause,
    message: `file "${filePath}" can't be read: ${cause instanceof Error ? cause.message : String(cause)}`,
  };
}

/**
 * Loads the entries in one YAML or JSON file: a list, where each entry has a
 * `slug`, or a map from each slug to its entry.
 *
 * @param filePath - Relative to the project root, eg `data/authors.yaml`.
 *
 * @example
 * ```ts
 * // data/authors.yaml:
 * // ada:
 * //   name: Ada Lovelace
 * authors: {
 *   loader: file("data/authors.yaml"),
 *   schema: z.strictObject({ name: z.string() }),
 * }
 * // authors.get("ada").metadata.name // "Ada Lovelace"
 * ```
 */
function file(
  filePath: string,
  { single = false }: FileOptions = {}
): Loader<FileInfo> {
  const loader: Loader<FileInfo> = {
    async load({ collection, root, watch }): Promise<LoadResult<FileInfo>> {
      watch(escapeGlob(filePath));

      const absolute = path.resolve(root, filePath);
      const relative = path.relative(root, absolute);

      let text: string;

      try {
        text = await readFile(absolute, "utf-8");
      } catch (error) {
        return { entries: [], issues: [readIssue(filePath, error)] };
      }

      if (formatOf(absolute) !== "data") {
        return {
          entries: [],
          issues: [
            {
              file: relative,
              message: `\`file()\` reads YAML or JSON (.yaml, .yml, .json), not "${path.basename(absolute)}". Load Markdown with \`directory()\``,
            },
          ],
        };
      }

      if (single) {
        const { entry, issues } = parse({
          file: path.basename(absolute),
          filePath: relative,
          format: "data",
          text,
        });

        return {
          entries: entry === undefined ? [] : [entry],
          issues: issues.map((issue) => ({ ...issue, file: relative })),
        };
      }

      const { entries, issues } = parseEntries({ filePath: relative, text });

      return {
        entries,
        issues: issues.map((issue) => ({ ...issue, file: relative })),
        warnings:
          entries.length === 0 && issues.length === 0
            ? [
                `${collection}: file "${filePath}" has no entries, so the collection is empty`,
              ]
            : [],
      };
    },
  };

  markBuiltIn(loader.load, [filePath]);

  return loader;
}

export { file, type FileOptions };
