import { hash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

import { closedFolders, removeStoppedFolders } from "./dev-documents";
import { openBodies } from "./dev-runtime";
import { createBodiesFile, StoredBody } from "./stored-body";
import type { BodiesFile } from "./stored-body";

/** How much the bodies nothing uses anymore can take up, beyond as much as the used ones do. */
const SPARE_BYTES = 1024 * 1024;

/**
 * The bodies of one builder's documents, on disk instead of in memory. Each
 * builder writes its own files, so two dev servers never write to the same one.
 */
class BodyStore {
  readonly #folder: string;
  /** By hash, so an equal body isn't written twice. */
  readonly #bodies = new Map<string, StoredBody>();
  #file: BodiesFile | undefined;
  #previous: string | undefined;

  constructor(folder: string) {
    this.#folder = folder;
  }

  /** Leaves its files to the next build to delete, since the saved cache points into one. */
  close(): void {
    closedFolders.add(this.#folder);
  }

  /** Deletes the files of stopped dev servers. Call it once no saved cache points into one. */
  removeStopped(): void {
    // Two servers can share a builder, and only one of them closed.
    closedFolders.delete(this.#folder);
    removeStoppedFolders(path.dirname(this.#folder));
  }

  add(body: string): StoredBody {
    return this.#add(Buffer.from(body), hash("sha1", body, "base64"));
  }

  /** Copies a body from another store's file, or returns `undefined` when the bytes there aren't it. */
  adopt(
    file: string,
    {
      hash: bodyHash,
      length,
      offset,
    }: Pick<StoredBody, "hash" | "length" | "offset">
  ): StoredBody | undefined {
    const bytes = openBodies(file).bytes(offset, length);

    return hash("sha1", bytes, "base64") === bodyHash
      ? this.#add(bytes, bodyHash)
      : undefined;
  }

  /**
   * Makes sure one file on disk holds every body in `used`, which is all of
   * them, and returns its path. Starts another file when someone deleted this
   * one or most of it is no longer used.
   */
  keep(used: ReadonlySet<StoredBody>): string | undefined {
    if (used.size === 0) {
      return undefined;
    }

    const size = [...used].reduce((sum, { length }) => sum + length, 0);
    let file = this.#file;

    if (
      file === undefined ||
      file.size > 2 * size + SPARE_BYTES ||
      !existsSync(file.path)
    ) {
      // One file back stays, since a module written before this can still open it.
      if (this.#previous !== undefined) {
        rmSync(this.#previous, { force: true });
      }

      this.#previous = file?.path;
      file = createBodiesFile(this.#folder);
      this.#file = file;
      this.#bodies.clear();
    }

    for (const body of used) {
      body.moveTo(file);
      this.#bodies.set(body.hash, body);
    }

    return file.path;
  }

  #add(bytes: Buffer, bodyHash: string): StoredBody {
    this.#file ??= createBodiesFile(this.#folder);

    const body =
      this.#bodies.get(bodyHash) ?? new StoredBody(this.#file, bytes, bodyHash);

    this.#bodies.set(bodyHash, body);

    return body;
  }
}

export { BodyStore };
