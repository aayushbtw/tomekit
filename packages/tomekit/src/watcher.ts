import { statSync, watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import path from "node:path";

import type { WatchTarget } from "./builder";

/** Collects changes this long before reporting them, so a save that touches several files rebuilds once. */
const SETTLE_MS = 5;

const DOT_SEGMENT = /(?:^|[\\/])\./u;

/** Whether `name`, relative to `folder`, is in a dot folder, which `glob` never loads from, or in a folder a `folder/**` pattern leaves out. */
function ignored(
  folder: string,
  name: string,
  patterns: readonly string[]
): boolean {
  const file = path.join(folder, name);

  // Only `folder/**` leaves out a folder. Other patterns match files, which the builder filters. A folder never matches its own `folder/**`, so that is checked without the `/**`.
  return (
    DOT_SEGMENT.test(name) ||
    patterns.some(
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

interface Watch {
  folder: string;
  ignore?: (name: string) => boolean;
  recursive: boolean;
}

function watchOf({ ignore, path: target }: WatchTarget): [string, Watch] {
  const found = nearestExisting(target);
  const patterns = JSON.stringify(ignore);

  if (found.path !== target) {
    return [
      `missing:${found.path}:${target}:${patterns}`,
      {
        folder: found.path,
        ignore: (name) => {
          const file = path.join(found.path, name);

          return contains(target, file)
            ? ignored(target, path.relative(target, file), ignore)
            : !contains(file, target);
        },
        recursive: true,
      },
    ];
  }

  if (!found.folder) {
    const folder = path.dirname(target);

    return [`file:${folder}`, { folder, recursive: false }];
  }

  return [
    `folder:${target}:${patterns}`,
    {
      folder: target,
      ignore: (name) => ignored(target, name, ignore),
      recursive: true,
    },
  ];
}

/**
 * Watches files and folders, and reports the absolute paths that changed in
 * one batch. A folder is watched with everything under it; a file through its
 * folder, so an editor that replaces the file on save is still seen.
 */
class FileWatcher {
  readonly #onChange: (files: readonly string[]) => Promise<void> | void;
  readonly #watchers = new Map<string, FSWatcher>();
  readonly #changed = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #reporting = false;
  #closed = false;

  constructor(onChange: (files: readonly string[]) => Promise<void> | void) {
    this.#onChange = onChange;
  }

  watch(targets: readonly WatchTarget[]) {
    if (this.#closed) {
      return;
    }

    const wanted = new Map(targets.map((target) => watchOf(target)));

    for (const [key, watcher] of this.#watchers) {
      if (!wanted.has(key)) {
        watcher.close();
        this.#watchers.delete(key);
      }
    }

    for (const [key, { folder, ignore, recursive }] of wanted) {
      if (!this.#watchers.has(key)) {
        this.#watchers.set(
          key,
          watch(
            folder,
            // On Linux, Node doesn't watch an ignored folder at all, eg `node_modules`.
            { ignore, recursive },
            (_event, name) => {
              this.#add(name === null ? folder : path.join(folder, name));
            }
          )
        );
      }
    }
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#changed.clear();

    for (const watcher of this.#watchers.values()) {
      watcher.close();
    }

    this.#watchers.clear();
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

    const files = [...this.#changed];
    this.#changed.clear();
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
