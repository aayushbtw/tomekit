import { hash } from "node:crypto";
import type { Dirent, Stats } from "node:fs";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { WatchTarget } from "./builder";
import { foldersUp, LOCKFILES } from "./cache";
import { isNumber, isString } from "./kind";
import { isPlainObject } from "./value";

/** Changed whenever a snapshot's shape or meaning changes, so older files are dropped. */
const FORMAT = "3";

/** A path the build read, relative to the root: only the path when it was missing; a folder's `entries` are everything under it, relative to it. */
type Input =
  | readonly [file: string]
  | readonly [file: string, entries: readonly string[]];

/** A file the build wrote, relative to the root: only the path when it was missing. */
type OutputStat =
  | readonly [file: string]
  | readonly [file: string, size: number, mtimeMs: number, ctimeMs: number];

/** What a build replays when none of its inputs changed. */
interface Snapshot {
  documents: number;
  inputs: Input[];
  key: string;
  outputs: OutputStat[];
  /** When the build started, by the file system's clock. */
  started: number;
  warnings: string[];
}

function isInput(value: unknown): value is Input {
  return (
    Array.isArray(value) &&
    isString(value[0]) &&
    (value.length === 1 ||
      (value.length === 2 &&
        Array.isArray(value[1]) &&
        value[1].every(isString)))
  );
}

function isOutputStat(value: unknown): value is OutputStat {
  return (
    Array.isArray(value) &&
    isString(value[0]) &&
    (value.length === 1 ||
      (value.length === 4 &&
        isNumber(value[1]) &&
        isNumber(value[2]) &&
        isNumber(value[3])))
  );
}

function isSnapshot(value: unknown): value is Snapshot {
  return (
    isPlainObject(value) &&
    "key" in value &&
    isString(value.key) &&
    "documents" in value &&
    isNumber(value.documents) &&
    "started" in value &&
    isNumber(value.started) &&
    "warnings" in value &&
    Array.isArray(value.warnings) &&
    value.warnings.every(isString) &&
    "inputs" in value &&
    Array.isArray(value.inputs) &&
    value.inputs.every(isInput) &&
    "outputs" in value &&
    Array.isArray(value.outputs) &&
    value.outputs.every(isOutputStat)
  );
}

/** `undefined` for a path that is missing or can't be stat'ed, on both sides of the check, so they compare alike. */
function statOf(file: string): Stats | undefined {
  try {
    return statSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

/** `statOf` for the path itself, so a symlink shows as one. */
function lstatOf(file: string): Stats | undefined {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function isUnchanged(output: OutputStat, stats: Stats | undefined): boolean {
  if (output.length === 1 || stats === undefined) {
    return output.length === 1 && stats === undefined;
  }

  const [, size, mtimeMs, ctimeMs] = output;

  // ctime too: it changes on every write, even one that keeps the size and the mtime.
  return (
    stats.size === size &&
    stats.mtimeMs === mtimeMs &&
    stats.ctimeMs === ctimeMs
  );
}

/** HFS+ and FAT keep whole seconds, hence the wider window. */
function isChangedSince({ ctimeMs, mtimeMs }: Stats, started: number): boolean {
  const window = ctimeMs % 1000 === 0 ? 2000 : 20;

  return Math.max(ctimeMs, mtimeMs) > started - window;
}

/** Where the root is from the working folder, which is usually the root itself: the kernel resolves a shorter path faster. */
function prefixOf(root: string): string {
  const base = path.relative(process.cwd(), root);

  return base === "" ? "" : `${base}${path.sep}`;
}

function located(prefix: string, file: string): string {
  // `path.relative` gives an absolute path across Windows drives.
  return path.isAbsolute(file) ? file : `${prefix}${file}`;
}

/** Every environment variable counts, since Vite reads them all while it imports the config; hashed so no secret lands on disk. */
function snapshotKey(root: string, configPath: string): string {
  const env = Object.keys(process.env)
    .toSorted()
    .map((name) => [name, process.env[name]]);

  // One string through one-shot `hash`: a third of the time of `hashOf`'s update per part.
  return hash(
    "sha1",
    JSON.stringify([
      FORMAT,
      path.relative(root, configPath),
      process.versions,
      env,
    ]),
    "base64"
  );
}

/** Skips dot folders and `ignore`d folders like `FileWatcher`. Throws on a symlinked folder, since `fs.glob` enters one on Windows and older Node, which this can't follow. */
function entriesOf(
  folder: string,
  ignore: readonly string[],
  listed: ReadonlyMap<string, Dirent[]>,
  under = ""
): string[] {
  const at = path.join(folder, under);
  const entries = listed.get(at) ?? readdirSync(at, { withFileTypes: true });

  return entries.flatMap((entry: Dirent) => {
    const child = path.join(under, entry.name);

    if (
      entry.isSymbolicLink() &&
      statSync(path.join(folder, child), {
        throwIfNoEntry: false,
      })?.isDirectory() === true
    ) {
      throw new Error(`symlinked folder: ${child}`);
    }

    if (!entry.isDirectory()) {
      return [child];
    }

    if (
      entry.name.startsWith(".") ||
      ignore.some((pattern) =>
        path.matchesGlob(path.join(folder, child), pattern)
      )
    ) {
      return [];
    }

    return [child, ...entriesOf(folder, ignore, listed, child)];
  });
}

/** Every folder under `folder` with its entries, but in `node_modules` and dot folders. Throws on a symlink: imports resolve through one to real paths, so no input records it. */
function listTree(
  folder: string,
  listed = new Map<string, Dirent[]>()
): Map<string, Dirent[]> {
  const entries = readdirSync(folder, { withFileTypes: true });

  listed.set(folder, entries);

  for (const entry of entries) {
    if (entry.name === "node_modules") {
      continue;
    }

    if (entry.isSymbolicLink()) {
      throw new Error(`symlink: ${path.join(folder, entry.name)}`);
    }

    if (entry.isDirectory() && !entry.name.startsWith(".")) {
      listTree(path.join(folder, entry.name), listed);
    }
  }

  return listed;
}

/** The snapshot in `file` when it has `key`, nothing it read changed since it started, and what it wrote is as it left it. */
function readSnapshot(
  file: string,
  { key, root }: { key: string; root: string }
): Snapshot | undefined {
  let parsed: unknown;

  // Only a cache: anything wrong with it means building without it.
  try {
    parsed = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return undefined;
  }

  if (!isSnapshot(parsed) || parsed.key !== key) {
    return undefined;
  }

  const { inputs, outputs, started } = parsed;
  const prefix = prefixOf(root);

  const unchanged =
    outputs.every((output) =>
      isUnchanged(output, statOf(located(prefix, output[0])))
    ) &&
    inputs.every(([input, entries]) => {
      const at = located(prefix, input);
      const stats = lstatOf(at);

      if (stats?.isSymbolicLink() === true) {
        return false;
      }

      if (entries === undefined || stats === undefined) {
        return entries === undefined && stats === undefined;
      }

      // A folder older than the build has the entries it had then, since adding, removing or renaming one changes its times.
      const inFolder = `${at}${path.sep}`;

      return (
        !isChangedSince(stats, started) &&
        entries.every((entry) => {
          const entryStats = statOf(`${inFolder}${entry}`);

          return (
            entryStats !== undefined && !isChangedSince(entryStats, started)
          );
        })
      );
    });

  return unchanged ? parsed : undefined;
}

function relativeTo(root: string, file: string): string {
  const inRoot = `${root}${path.sep}`;

  if (file === root) {
    return ".";
  }

  return file.startsWith(inRoot)
    ? file.slice(inRoot.length)
    : path.relative(root, file);
}

/** Marks `file` as a build starts, so it can't replay mid-build and its mtime is the start by the file system's clock, which can differ from this process's. */
async function clearSnapshot(file: string, marker: string): Promise<boolean> {
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, marker);

    return true;
  } catch {
    return false;
  }
}

/** Does nothing when another build marked `file` since; paths under a `watched` folder are left to that folder. */
function writeSnapshot(
  file: string,
  {
    documents,
    files,
    key,
    marker,
    outputs,
    root,
    warnings,
    watched,
  }: {
    documents: number;
    /** Files the build read besides `watched`, tomekit's code and the lockfiles. */
    files: readonly string[];
    key: string;
    marker: string;
    outputs: readonly string[];
    root: string;
    warnings: readonly string[];
    watched: readonly WatchTarget[];
  }
): void {
  const prefix = prefixOf(root);
  const started = statOf(file)?.mtimeMs;

  if (started === undefined || readFileSync(file, "utf-8") !== marker) {
    return;
  }

  const inputs: Input[] = [];
  const seen = new Set<string>();
  const folders: string[] = [];
  const inRoot = `${root}${path.sep}`;
  const code = import.meta.dirname;
  // tomekit's own modules are left to `code`, which holds every one.
  const targets = watched.filter(
    (target) => !target.path.startsWith(`${code}${path.sep}`)
  );

  // Folders outside the root can't be walked like it for symlinks.
  for (const input of [...targets.map((target) => target.path), ...files]) {
    if (input !== root && !input.startsWith(inRoot)) {
      throw new Error(`outside the root: ${input}`);
    }
  }

  const listed = listTree(root);

  function statInput(relative: string): Stats | undefined {
    const stats = lstatOf(located(prefix, relative));

    // `statSync` follows it, so a retargeted link would look unchanged.
    if (stats?.isSymbolicLink() === true) {
      throw new Error(`symlinked input: ${relative}`);
    }

    return stats;
  }

  function add(input: string, ignore: readonly string[]) {
    const relative = relativeTo(root, input);

    if (seen.has(relative)) {
      return;
    }

    seen.add(relative);
    const stats = statInput(relative);

    if (stats === undefined) {
      inputs.push([relative]);

      return;
    }

    inputs.push([
      relative,
      stats.isDirectory() ? entriesOf(input, ignore, listed) : [],
    ]);

    // Only a folder that skips nothing holds every file under it.
    if (stats.isDirectory() && ignore.length === 0) {
      folders.push(`${relative}${path.sep}`);
    }
  }

  // tomekit's code with every module next to it, like `codeKey`.
  add(code, []);

  // Up to the closest folder with a lockfile, the one `codeKey` reads.
  for (const folder of foldersUp(root)) {
    const before = inputs.length;

    for (const name of LOCKFILES) {
      add(path.join(folder, name), []);
    }

    if (inputs.slice(before).some((input) => input.length === 2)) {
      break;
    }
  }

  for (const target of targets) {
    add(target.path, target.ignore);
  }

  /** Only its own times, which replacing the folder in it changes. */
  function addParents(child: string) {
    const parent = path.dirname(child);
    const relative = relativeTo(root, parent);

    // The root changes on every build, eg when Vite empties `dist`.
    if (child === root || parent === root || seen.has(relative)) {
      return;
    }

    seen.add(relative);
    inputs.push(
      statInput(relative) === undefined ? [relative] : [relative, []]
    );
    addParents(parent);
  }

  for (const target of targets) {
    addParents(target.path);
  }

  for (const input of files) {
    const relative = relativeTo(root, input);

    // Eg a module that is a content file, which saves a stat per module.
    const covered = folders.some(
      (folder) =>
        relative.startsWith(folder) &&
        !relative
          .slice(folder.length)
          .split(path.sep)
          .some((segment) => segment.startsWith("."))
    );

    if (!covered) {
      add(input, []);
      addParents(input);
    }
  }

  const snapshot: Snapshot = {
    documents,
    inputs,
    key,
    outputs: outputs.map((output): OutputStat => {
      const relative = relativeTo(root, output);
      const stats = statOf(output);

      return stats === undefined
        ? [relative]
        : [relative, stats.size, stats.mtimeMs, stats.ctimeMs];
    }),
    started,
    warnings: [...warnings],
  };

  // In place: a build that reads it half written can't parse it, so builds in full.
  writeFileSync(file, JSON.stringify(snapshot));
}

export {
  clearSnapshot,
  readSnapshot,
  type Snapshot,
  snapshotKey,
  writeSnapshot,
};
