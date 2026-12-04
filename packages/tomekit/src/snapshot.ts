import { hash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { WatchTarget } from "./builder";
import { foldersUp, LOCKFILES } from "./cache";
import { isNumber, isString } from "./kind";
import { isPlainObject } from "./value";

/** Changed whenever a snapshot's shape or meaning changes, so older files are dropped. */
const FORMAT = "4";

/** A pattern part that can match a dot folder, eg `.drafts`, `{.drafts,x}` or `[.]drafts`. */
const DOT_SEGMENT = /(?:^|[/\\{,[])\./u;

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

/** Skips dot folders and `ignore`d folders like `FileWatcher`. Throws on a symlink: `statSync` follows it, so a retargeted link, or one through a retargeted folder, would look unchanged. */
async function entriesOf(
  folder: string,
  ignore: readonly string[],
  under = ""
): Promise<string[]> {
  const entries = await readdir(`${folder}${path.sep}${under}`, {
    withFileTypes: true,
  });

  // Before any nested listing starts, so none is left to reject unawaited.
  if (entries.some((entry) => entry.isSymbolicLink())) {
    throw new Error(`symlink in ${folder}${path.sep}${under}`);
  }

  const children: string[] = [];
  const nested: Promise<string[]>[] = [];

  for (const entry of entries) {
    const child = `${under}${entry.name}`;

    if (
      entry.isDirectory() &&
      (entry.name.startsWith(".") ||
        ignore.some((pattern) =>
          path.matchesGlob(`${folder}${path.sep}${child}`, pattern)
        ))
    ) {
      continue;
    }

    children.push(child);

    if (entry.isDirectory()) {
      nested.push(entriesOf(folder, ignore, `${child}${path.sep}`));
    }
  }

  const listed = await Promise.all(nested);

  return [...children, ...listed.flat()];
}

/** `entriesOf` as an input, or `undefined` instead of rejecting, since a caller that throws before awaiting it would leave it unhandled. */
async function listInput(
  relative: string,
  folder: string,
  ignore: readonly string[]
): Promise<Input | undefined> {
  try {
    return [relative, await entriesOf(folder, ignore)];
  } catch {
    return undefined;
  }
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

/** What a build read, for `writeSnapshot`; paths under a `watched` folder are left to that folder. Throws when a change to one might not show. */
async function snapshotInputs({
  files,
  imports,
  patterns,
  root,
  watched,
}: {
  /** Files the build read besides `watched`, tomekit's code and the lockfiles. */
  files: readonly string[];
  /** What the config imports, from `runnerImport`. */
  imports: readonly string[];
  /** Every `watch` include pattern, absolute. */
  patterns: readonly string[];
  root: string;
  watched: readonly WatchTarget[];
}): Promise<Input[]> {
  const prefix = prefixOf(root);
  const inputs: Input[] = [];
  const listed: Promise<Input | undefined>[] = [];
  const seen = new Set<string>();
  const folders: string[] = [];
  const inRoot = `${root}${path.sep}`;
  const code = import.meta.dirname;
  const inCode = `${code}${path.sep}`;

  // A local import resolves through links, `package.json` fields and files that don't exist yet, which its path can't show. Packages are left to the lockfile.
  if (imports.some((input) => !input.startsWith(inCode))) {
    throw new Error("the config imports a local file");
  }

  // `entriesOf` skips dot folders, which a pattern can still match.
  if (patterns.some((pattern) => DOT_SEGMENT.test(relativeTo(root, pattern)))) {
    throw new Error("a pattern names a dot folder");
  }

  // tomekit's own modules are left to `code`, which holds every one.
  const targets = watched.filter((target) => !target.path.startsWith(inCode));

  // `addParents` stops at the root, so a folder replaced above an input outside it wouldn't show.
  for (const input of [...targets.map((target) => target.path), ...files]) {
    if (input !== root && !input.startsWith(inRoot)) {
      throw new Error(`outside the root: ${input}`);
    }
  }

  function statInput(relative: string): Stats | undefined {
    const stats = lstatOf(located(prefix, relative));

    // `statSync` follows it, so a retargeted link would look unchanged.
    if (stats?.isSymbolicLink() === true) {
      throw new Error(`symlinked input: ${relative}`);
    }

    return stats;
  }

  function add(
    input: string,
    ignore: readonly string[],
    relative = relativeTo(root, input)
  ) {
    if (seen.has(relative)) {
      return;
    }

    seen.add(relative);
    const stats = statInput(relative);

    if (stats === undefined) {
      inputs.push([relative]);

      return;
    }

    if (stats.isDirectory()) {
      listed.push(listInput(relative, input, ignore));
    } else {
      inputs.push([relative, []]);
    }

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
    // Once per folder: `path.relative` costs more than the `lstat`.
    const base =
      folder === root ? "" : `${relativeTo(root, folder)}${path.sep}`;

    for (const name of LOCKFILES) {
      add(path.join(folder, name), [], `${base}${name}`);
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

  for (const input of await Promise.all(listed)) {
    if (input === undefined) {
      throw new Error("a folder holds a symlink or can't be listed");
    }

    inputs.push(input);
  }

  return inputs;
}

/** Does nothing when another build marked `file` since. */
function writeSnapshot(
  file: string,
  {
    documents,
    inputs,
    key,
    marker,
    outputs,
    root,
    warnings,
  }: {
    documents: number;
    inputs: Input[];
    key: string;
    marker: string;
    outputs: readonly string[];
    root: string;
    warnings: readonly string[];
  }
): void {
  const started = statOf(file)?.mtimeMs;

  if (started === undefined || readFileSync(file, "utf-8") !== marker) {
    return;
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
  type Input,
  readSnapshot,
  type Snapshot,
  snapshotInputs,
  snapshotKey,
  writeSnapshot,
};
