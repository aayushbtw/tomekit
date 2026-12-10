import { hash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstatSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { WatchTarget } from "./builder";
import { foldersUp, LOCKFILES } from "./cache";
import { fileStatOf, isFileStat, isUnchanged } from "./collection";
import type { FileStat } from "./collection";
import { isBoolean, isNumber, isString } from "./kind";
import { isPlainObject } from "./value";

/** Changed whenever a snapshot's shape or meaning changes, so older files are dropped. */
const FORMAT = "7";

/** A path the build read, relative to the root: only the path when it was missing; a folder's `entries` are everything under it, relative to it. */
type Input =
  | readonly [file: string]
  | readonly [file: string, entries: readonly string[]];

/** The environment variables a build depends on, with their values hashed so no secret lands on disk. */
interface SnapshotEnv {
  hash: string;
  /** Whether the build listed every name, eg with `Object.keys(process.env)`, so adding or removing any variable counts. */
  listed: boolean;
  /** Sorted. */
  names: string[];
}

/** What a build replays when none of its inputs changed. */
interface Snapshot {
  documents: number;
  env: SnapshotEnv;
  images: string[];
  inputs: Input[];
  key: string;
  outputs: FileStat[];
  /** When the build started, by the file system's clock. */
  started: number;
  warnings: string[];
}

/** `names` plus `NODE_ENV` and every `VITE_` variable in `env`, which Vite reads before recording starts. */
function countedNames(
  names: Iterable<string>,
  env: NodeJS.ProcessEnv
): string[] {
  const counted = new Set(names).add("NODE_ENV");

  for (const name of Object.keys(env)) {
    if (name.startsWith("VITE_")) {
      counted.add(name);
    }
  }

  return [...counted].toSorted();
}

function envHash(
  names: readonly string[],
  listed: boolean,
  env: NodeJS.ProcessEnv
): string {
  return hash(
    "sha1",
    JSON.stringify([
      names.map((name) => [name, env[name] ?? null]),
      listed ? Object.keys(env).toSorted() : null,
    ]),
    "base64"
  );
}

/** Records the names of the environment variables read while it records, by putting a proxy in place of `process.env`. */
class EnvReads {
  /** One proxy for every recorder, so builds that overlap never put back each other's. */
  static readonly #recording = new Set<EnvReads>();
  static #installed:
    | { original: NodeJS.ProcessEnv; proxy: NodeJS.ProcessEnv }
    | undefined;

  readonly #names = new Set<string>();
  #listed = false;
  /** Set when `process.env` can't be replaced, so every variable counts. */
  #unrecorded = false;

  static #install(): void {
    const original = process.env;

    const read = (name: string | symbol) => {
      if (isString(name)) {
        for (const recorder of EnvReads.#recording) {
          recorder.#names.add(name);
        }
      }
    };

    const list = () => {
      for (const recorder of EnvReads.#recording) {
        recorder.#listed = true;
      }
    };

    const proxy = new Proxy(original, {
      get(target, name) {
        read(name);

        // `process.env` can't hold a symbol, and `Object.prototype` has none.
        return isString(name) ? target[name] : undefined;
      },
      // `Object.keys` and `for…in` call it for every name, without reading a value.
      getOwnPropertyDescriptor(target, name) {
        list();

        return Reflect.getOwnPropertyDescriptor(target, name);
      },
      has(target, name) {
        read(name);

        return Reflect.has(target, name);
      },
      ownKeys(target) {
        list();

        return Reflect.ownKeys(target);
      },
      // Without a receiver: through the proxy, `process.env` rejects the descriptor an assignment defines.
      set(target, name, value) {
        return Reflect.set(target, name, value);
      },
    });

    try {
      process.env = proxy;
    } catch {
      // Checked below.
    }

    if (process.env === proxy) {
      EnvReads.#installed = { original, proxy };
    }
  }

  start(): void {
    const recording = EnvReads.#recording;

    if (recording.has(this)) {
      return;
    }

    if (recording.size === 0) {
      EnvReads.#install();
    }

    recording.add(this);

    if (EnvReads.#installed === undefined) {
      this.#unrecorded = true;
    }
  }

  stop(): void {
    const recording = EnvReads.#recording;

    if (!recording.delete(this) || recording.size > 0) {
      return;
    }

    const installed = EnvReads.#installed;
    EnvReads.#installed = undefined;

    // Replaced since by someone else, who then owns putting it back.
    if (installed !== undefined && process.env === installed.proxy) {
      process.env = installed.original;
    }
  }

  /** What `writeSnapshot` stores, with the values in `env`, the environment as the build started. */
  snapshotEnv(env: NodeJS.ProcessEnv): SnapshotEnv {
    const listed = this.#listed || this.#unrecorded;

    const names = countedNames(
      this.#unrecorded ? Object.keys(env) : this.#names,
      env
    );

    return { hash: envHash(names, listed, env), listed, names };
  }
}

function isSnapshotEnv(value: unknown): value is SnapshotEnv {
  return (
    isPlainObject(value) &&
    "hash" in value &&
    isString(value.hash) &&
    "listed" in value &&
    isBoolean(value.listed) &&
    "names" in value &&
    Array.isArray(value.names) &&
    value.names.every(isString)
  );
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

function isSnapshot(value: unknown): value is Snapshot {
  return (
    isPlainObject(value) &&
    "key" in value &&
    isString(value.key) &&
    "env" in value &&
    isSnapshotEnv(value.env) &&
    "documents" in value &&
    isNumber(value.documents) &&
    "images" in value &&
    Array.isArray(value.images) &&
    value.images.every(isString) &&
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
    value.outputs.every(isFileStat)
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

function snapshotKey(root: string, configPath: string): string {
  // One string through one-shot `hash`: a third of the time of `hashOf`'s update per part.
  return hash(
    "sha1",
    JSON.stringify([FORMAT, path.relative(root, configPath), process.versions]),
    "base64"
  );
}

/** Every entry, dot folders and excluded ones too, since no pattern check can tell what a glob loads. Throws on a symlink: `statSync` follows it, so a retargeted link, or one through a retargeted folder, would look unchanged. */
async function entriesOf(folder: string, under = ""): Promise<string[]> {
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

    children.push(child);

    if (entry.isDirectory()) {
      nested.push(entriesOf(folder, `${child}${path.sep}`));
    }
  }

  const listed = await Promise.all(nested);

  return [...children, ...listed.flat()];
}

/** `entriesOf` as an input, or `undefined` instead of rejecting, since a caller that throws before awaiting it would leave it unhandled. */
async function listInput(
  relative: string,
  folder: string
): Promise<Input | undefined> {
  try {
    return [relative, await entriesOf(folder)];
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

  const { env } = parsed;

  if (
    envHash(countedNames(env.names, process.env), env.listed, process.env) !==
    env.hash
  ) {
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
  documentFiles,
  files,
  imports,
  root,
  watched,
}: {
  /** Each document's file, relative to the root as `directory()` gives it, so already normalized. */
  documentFiles: readonly string[];
  /** Other files the build read besides `watched`, tomekit's code and the lockfiles. */
  files: readonly string[];
  /** What the config imports, from `runnerImport`. */
  imports: readonly string[];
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

  // tomekit's own modules are left to `code`, which holds every one.
  const targets = watched.filter((target) => !target.path.startsWith(inCode));

  // `addParents` stops at the root, so a folder replaced above an input outside it wouldn't show.
  for (const input of [...targets.map((target) => target.path), ...files]) {
    if (input !== root && !input.startsWith(inRoot)) {
      throw new Error(`outside the root: ${input}`);
    }
  }

  const outside = documentFiles.find(
    (file) => path.isAbsolute(file) || file.startsWith(`..${path.sep}`)
  );

  if (outside !== undefined) {
    throw new Error(`outside the root: ${outside}`);
  }

  function statInput(relative: string): Stats | undefined {
    const stats = lstatOf(located(prefix, relative));

    // `statSync` follows it, so a retargeted link would look unchanged.
    if (stats?.isSymbolicLink() === true) {
      throw new Error(`symlinked input: ${relative}`);
    }

    return stats;
  }

  function add(input: string, relative = relativeTo(root, input)) {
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
      listed.push(listInput(relative, input));
      folders.push(`${relative}${path.sep}`);
    } else {
      inputs.push([relative, []]);
    }
  }

  // tomekit's code with every module next to it, like `codeKey`.
  add(code);

  // Up to the closest folder with a lockfile, the one `codeKey` reads.
  for (const folder of foldersUp(root)) {
    const before = inputs.length;

    // Once per folder: `path.relative` costs more than the `lstat`.
    const base =
      folder === root ? "" : `${relativeTo(root, folder)}${path.sep}`;

    for (const name of LOCKFILES) {
      add(path.join(folder, name), `${base}${name}`);
    }

    if (inputs.slice(before).some((input) => input.length === 2)) {
      break;
    }
  }

  for (const target of targets) {
    add(target.path);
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

  // Eg every content file and a module that is one, which saves a stat per file.
  function addUnlisted(relative: string, input?: string) {
    if (!folders.some((folder) => relative.startsWith(folder))) {
      const absolute = input ?? path.join(root, relative);

      add(absolute, relative);
      addParents(absolute);
    }
  }

  for (const input of files) {
    addUnlisted(relativeTo(root, input), input);
  }

  for (const file of documentFiles) {
    addUnlisted(file);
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
    env,
    images,
    inputs,
    key,
    marker,
    outputs,
    root,
    warnings,
  }: {
    documents: number;
    env: SnapshotEnv;
    images: readonly string[];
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
    env,
    images: [...images],
    inputs,
    key,
    outputs: outputs.map((output) =>
      fileStatOf(relativeTo(root, output), statOf(output))
    ),
    started,
    warnings: [...warnings],
  };

  // In place: a build that reads it half written can't parse it, so builds in full.
  writeFileSync(file, JSON.stringify(snapshot));
}

export {
  clearSnapshot,
  EnvReads,
  type Input,
  readSnapshot,
  type Snapshot,
  snapshotInputs,
  snapshotKey,
  writeSnapshot,
};
