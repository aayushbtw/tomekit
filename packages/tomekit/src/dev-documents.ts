import { hash } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { replaceFileSync } from "./generate";
import type { ModuleCollection } from "./generate";
import { isJsonList, restoreDatesArguments } from "./serialize";

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    // Any other error, eg `EPERM`, means the process exists.
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

function removeStoppedFolders(directory: string) {
  const names = existsSync(directory) ? readdirSync(directory) : [];

  for (const name of names) {
    const pid = /^(?<pid>\d+)-[\da-f-]+$/u.exec(name)?.groups?.pid;

    if (pid !== undefined && !isRunning(Number(pid))) {
      try {
        rmSync(path.join(directory, name), { force: true, recursive: true });
      } catch {
        // Another process that starts now can be removing it too.
      }
    }
  }
}

/**
 * Writes each collection that is all JSON to a file in `folder`, and returns the files by collection name.
 * Documents go in JSON files because, as source text, they cost Vite and V8 many times their size in memory.
 */
function writeDevDocuments(
  folder: string,
  collections: readonly ModuleCollection[]
): ReadonlyMap<string, string> {
  if (!existsSync(folder)) {
    removeStoppedFolders(path.dirname(folder));
  }

  const files = new Map<string, string>();

  for (const { name, serialized } of collections) {
    if (isJsonList(serialized)) {
      // The hash keeps names apart that differ only in case on a case-insensitive file system.
      const id = hash("sha1", name, "hex").slice(0, 12);
      const file = path.join(folder, `${name}.${id}.json`);

      replaceFileSync(file, restoreDatesArguments(serialized));
      files.set(name, file);
    }
  }

  return files;
}

export { writeDevDocuments };
