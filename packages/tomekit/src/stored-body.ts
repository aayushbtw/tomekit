import { randomUUID } from "node:crypto";
import { mkdirSync, writeSync } from "node:fs";
import path from "node:path";

import { openBodies } from "./dev-runtime";
import type { OpenBodies } from "./dev-runtime";

/** An append-only file, which only the store that made it writes to. */
interface BodiesFile {
  open: OpenBodies;
  path: string;
  size: number;
}

function createBodiesFile(folder: string): BodiesFile {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${randomUUID()}.txt`);

  return { open: openBodies(file, "wx+"), path: file, size: 0 };
}

/** Returns where the bytes start. */
function append(file: BodiesFile, bytes: Buffer): number {
  const offset = file.size;
  let written = 0;

  while (written < bytes.length) {
    written += writeSync(
      file.open.descriptor,
      bytes,
      written,
      bytes.length - written,
      offset + written
    );
  }

  file.size += bytes.length;

  return offset;
}

/** Only `hash` and `length` are fields, so documents compare by what their bodies hold, not by where they are, and without reading any. */
class StoredBody {
  readonly hash: string;
  readonly length: number;
  #file: BodiesFile;
  #offset: number;

  constructor(file: BodiesFile, bytes: Buffer, hash: string) {
    this.hash = hash;
    this.length = bytes.length;
    this.#file = file;
    this.#offset = append(file, bytes);
  }

  get offset(): number {
    return this.#offset;
  }

  /** Valid until another body of the same file is read. */
  bytes(): Buffer {
    return this.#file.open.bytes(this.#offset, this.length);
  }

  moveTo(file: BodiesFile): void {
    if (this.#file !== file) {
      this.#offset = append(file, this.bytes());
      this.#file = file;
    }
  }
}

export { type BodiesFile, createBodiesFile, StoredBody };
