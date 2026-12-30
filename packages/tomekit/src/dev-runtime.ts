import type { DateParent, DatesAt, restoreDates } from "./query";

interface OpenBodies {
  /** Valid until the next call. */
  bytes(offset: number, length: number): Buffer;
  readonly descriptor: number;
}

declare global {
  /** Each open bodies file by path, so every module that reads one shares a descriptor. */
  var tomekitOpenBodies:
    | {
        closing: FinalizationRegistry<{ descriptor: number; file: string }>;
        files: Map<string, WeakRef<OpenBodies>>;
      }
    | undefined;
}

/**
 * Opens a bodies file. It stays readable after someone deletes it, and closes
 * once nothing that could read a body from it is left. Inlined in the dev
 * module, so it takes globals a collection can be named after from
 * `globalThis`.
 *
 * @internal
 */
function openBodies(file: string, flags = "r"): OpenBodies {
  const { closeSync, openSync, readSync } =
    globalThis.process.getBuiltinModule("node:fs");

  const files =
    globalThis.tomekitOpenBodies?.files ??
    new Map<string, WeakRef<OpenBodies>>();

  globalThis.tomekitOpenBodies ??= {
    closing: new globalThis.FinalizationRegistry((closed) => {
      closeSync(closed.descriptor);

      if (files.get(closed.file)?.deref() === undefined) {
        files.delete(closed.file);
      }
    }),
    files,
  };

  const shared = files.get(file)?.deref();

  if (shared !== undefined) {
    return shared;
  }

  const descriptor = openSync(file, flags);
  let buffer = globalThis.Buffer.alloc(0);

  const bodies = {
    bytes(offset: number, length: number) {
      if (buffer.length < length) {
        buffer = globalThis.Buffer.allocUnsafeSlow(length);
      }

      if (readSync(descriptor, buffer, 0, length, offset) !== length) {
        throw new globalThis.RangeError(
          `${file} was cut short while it was in use. Restart the dev server`
        );
      }

      return buffer.subarray(0, length);
    },
    descriptor,
  };

  files.set(file, new globalThis.WeakRef(bodies));
  globalThis.tomekitOpenBodies.closing.register(bodies, { descriptor, file });

  return bodies;
}

/** A collection's documents in a dev documents file: each `body` is `null` when `places` says where to read it. */
type DevDocuments = readonly [
  documents: readonly DateParent[],
  dates: readonly DatesAt[],
  places: readonly (readonly [offset: number, length: number] | null)[],
  bodiesFile: string | null,
];

/**
 * Inlined in the dev module like `openBodies`.
 *
 * @internal
 */
function devDocuments(
  [documents, dates, places, bodiesFile]: DevDocuments,
  restore: typeof restoreDates,
  open: typeof openBodies
): readonly DateParent[] {
  restore(documents, dates);
  const bodies = bodiesFile === null ? undefined : open(bodiesFile);

  for (const [index, document] of documents.entries()) {
    const place = places[index] ?? null;

    if (bodies !== undefined && place !== null) {
      let read = () => bodies.bytes(...place).toString("utf-8");

      Object.defineProperty(document, "body", {
        configurable: true,
        enumerable: true,
        get() {
          const value = read();

          // Not `Object.defineProperty`, which throws on a document someone froze.
          globalThis.Reflect.defineProperty(document, "body", {
            configurable: true,
            enumerable: true,
            value,
            writable: true,
          });

          return value;
        },
        set(value: string) {
          // A sealed document's `body` can change, but can't become a plain property.
          if (
            this === document &&
            Object.isSealed(this) &&
            !Object.isFrozen(this)
          ) {
            read = () => value;

            return;
          }

          Object.defineProperty(this, "body", {
            configurable: true,
            enumerable: true,
            value,
            writable: true,
          });
        },
      });
    }
  }

  return documents;
}

export { devDocuments, openBodies, type OpenBodies };
