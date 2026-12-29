import { existsSync, statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import path from "node:path";

import type { WatchTarget } from "./builder";

/** Collects changes this long before reporting them, so a save that touches several files rebuilds once. */
const SETTLE_MS = 5;

/** Longer than a watcher takes to start. On macOS, opening or closing one restarts the others, and no change made meanwhile is reported. */
const START_MS = 100;

/** Stops a loader or transform that watches something new on every run from rebuilding forever. */
const MAX_RECHECKS = 3;

const DOT_SEGMENT = /(?:^|[\\/])\./u;

/** Whether `name`, relative to the target, has a dot name when no pattern can name one, or is in a folder a `folder/**` pattern leaves out. */
function ignored(
  { dotNames, ignore, path: folder }: WatchTarget,
  name: string
): boolean {
  const file = path.join(folder, name);

  // Only `folder/**` leaves out a folder. Other patterns match files, which the builder filters. A folder never matches its own `folder/**`, so that is checked without the `/**`.
  return (
    (!dotNames && DOT_SEGMENT.test(name)) ||
    ignore.some(
      (pattern) =>
        pattern.endsWith("/**") &&
        (path.matchesGlob(file, pattern) ||
          path.matchesGlob(file, pattern.slice(0, -"/**".length)))
    )
  );
}

function contains(folder: string, file: string): boolean {
  const relative = path.relative(folder, file);

  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

interface Found {
  folder: boolean;
  path: string;
}

function nearestExisting(file: string): Found {
  try {
    return { folder: statSync(file).isDirectory(), path: file };
  } catch {
    return { folder: true, path: nearestExisting(path.dirname(file)).path };
  }
}

/** Changes when `folder` is deleted and made again, since on Linux a watcher stays on the deleted one. */
function identityOf(folder: string): string {
  const stats = statSync(folder, { throwIfNoEntry: false });

  return `${stats?.ino}:${stats?.birthtimeMs}`;
}

interface Watch {
  folder: string;
  ignore?: (name: string) => boolean;
  recursive: boolean;
}

function watchOf(watched: WatchTarget): [string, Watch] {
  const { dotNames, ignore, path: target } = watched;
  const found = nearestExisting(target);
  const patterns = JSON.stringify([dotNames, ignore]);

  if (found.path !== target) {
    return [
      `missing:${found.path}:${identityOf(found.path)}:${target}:${patterns}`,
      {
        folder: found.path,
        ignore: (name) => {
          const file = path.join(found.path, name);

          return contains(target, file)
            ? ignored(watched, path.relative(target, file))
            : !contains(file, target);
        },
        recursive: true,
      },
    ];
  }

  if (!found.folder) {
    const folder = path.dirname(target);

    return [
      `file:${folder}:${identityOf(folder)}`,
      { folder, recursive: false },
    ];
  }

  return [
    `folder:${target}:${identityOf(target)}:${patterns}`,
    {
      folder: target,
      ignore: (name) => ignored(watched, name),
      recursive: true,
    },
  ];
}

interface Opened {
  /** What the target is watched under. */
  key: string;
  recursive: boolean;
}

/**
 * Watches files and folders, and reports the absolute paths that changed in
 * one batch. A folder is watched with everything under it; a file through its
 * folder, so an editor that replaces the file on save is still seen.
 */
class FileWatcher {
  readonly #onChange: (files: readonly string[]) => Promise<void> | void;
  readonly #matters: (file: string) => boolean;
  readonly #watchers = new Map<string, FSWatcher>();
  readonly #changed = new Set<string>();
  /** The files in `#changed` that a watcher reported. */
  readonly #seen = new Set<string>();
  /** What can have changed unseen while watchers opened or closed, reported once they have started. */
  readonly #unseen = new Set<string>();
  #unseenTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whether a watcher opened or closed since the last build ended. */
  #restarted = false;
  /** How many times `#unseen` was reported since a change that matters was seen. */
  #rechecks = 0;
  #started = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reporting = false;
  #closed = false;

  /** Calls `onChange` with the changed files that `matters` returns true for, if any. */
  constructor(
    onChange: (files: readonly string[]) => Promise<void> | void,
    matters: (file: string) => boolean = () => true
  ) {
    this.#onChange = onChange;
    this.#matters = matters;
  }

  /** Watches `targets`. The rest closes once a build is no longer `loading`, since until then it may still read a file that `targets` lacks, and once a recheck can follow. */
  watch(
    targets: readonly WatchTarget[],
    { loading = false }: { loading?: boolean } = {}
  ) {
    if (this.#closed) {
      return;
    }

    const wanted = new Set<string>();
    const folders: string[] = [];

    for (const target of targets) {
      const { key, recursive } = this.#open(target);
      wanted.add(key);

      if (recursive) {
        folders.push(target.path);
      }
    }

    if (loading) {
      return;
    }

    const canRecheck = this.#rechecks < MAX_RECHECKS;

    for (const [key, watcher] of this.#watchers) {
      // Each close restarts the rest and loses changes, so an unwanted watcher stays open until a build that can recheck.
      if (canRecheck && !wanted.has(key)) {
        watcher.close();
        this.#watchers.delete(key);
        this.#restarted = true;
      }
    }

    if (!this.#started) {
      // The first build opens every watcher, and isn't worth running twice.
      this.#started = true;
      this.#unseen.clear();
    } else if (this.#restarted && canRecheck) {
      this.#reportUnseen(folders);
    }

    this.#restarted = false;
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#cancelRecheck();
    this.#changed.clear();

    for (const watcher of this.#watchers.values()) {
      watcher.close();
    }

    this.#watchers.clear();
  }

  #open(target: WatchTarget): Opened {
    const [key, { folder, ignore, recursive }] = watchOf(target);

    if (this.#watchers.has(key)) {
      return { key, recursive };
    }

    const opened = performance.now();
    const afterFirstBuild = this.#started;

    try {
      this.#watchers.set(
        key,
        watch(
          folder,
          // On Linux, Node doesn't watch an ignored folder at all, eg `node_modules`.
          { ignore, recursive },
          (_event, name) => {
            const file = name === null ? folder : path.join(folder, name);

            // macOS also reports what happened just before a watcher opened, eg a loader making the folder it watches.
            if (afterFirstBuild && performance.now() - opened < START_MS) {
              this.#unseen.add(file);

              return;
            }

            this.#seen.add(file);
            this.#add(file);
          }
        )
      );
    } catch (error) {
      // Deleted since `watchOf` found it, so its nearest existing folder is watched instead.
      if (!existsSync(folder)) {
        return this.#open(target);
      }

      throw error;
    }

    this.#cancelRecheck();
    this.#restarted = true;
    this.#unseen.add(target.path);

    return { key, recursive };
  }

  #reportUnseen(folders: readonly string[]) {
    for (const folder of folders) {
      this.#unseen.add(folder);
    }

    this.#cancelRecheck();
    this.#unseenTimer = setTimeout(() => {
      this.#unseenTimer = undefined;
      this.#rechecks += 1;

      for (const file of this.#unseen) {
        this.#add(file);
      }

      this.#unseen.clear();
    }, START_MS);
  }

  #cancelRecheck() {
    clearTimeout(this.#unseenTimer);
    this.#unseenTimer = undefined;
  }

  #add(file: string) {
    this.#changed.add(file);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.#report();
    }, SETTLE_MS);
  }

  async #report() {
    if (this.#reporting || this.#closed || this.#changed.size === 0) {
      return;
    }

    // Every file, not just until the first match: `matters` drops what each one invalidates.
    const files = [...this.#changed].filter((file) => this.#matters(file));

    if (files.some((file) => this.#seen.has(file))) {
      this.#rechecks = 0;
    }

    this.#changed.clear();
    this.#seen.clear();

    if (files.length === 0) {
      return;
    }

    this.#reporting = true;

    try {
      await this.#onChange(files);
    } finally {
      this.#reporting = false;
      void this.#report();
    }
  }
}

export { contains, FileWatcher, ignored };
