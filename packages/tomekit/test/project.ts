import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { onTestFinished } from "vite-plus/test";

import type { BuiltDocument } from "../src/collection";
import { assertContentValue } from "../src/value";
import type { ContentValue } from "../src/value";

const TMP = path.join(import.meta.dirname, ".tmp");

async function writeFiles(
  root: string,
  files: Record<string, string | Uint8Array>
) {
  await Promise.all(
    Object.entries(files).map(async ([file, source]) => {
      const target = path.join(root, file);
      await mkdir(path.dirname(target), { recursive: true });
      // `writeFile` empties the file before writing, so a watcher could read it blank. A dot name is never loaded.
      const temporary = path.join(path.dirname(target), `.${randomUUID()}`);
      await writeFile(temporary, source);
      await rename(temporary, target);
    })
  );
}

/** A throwaway project inside the repo, so its files resolve this repo's node_modules. */
async function createProject(files: Record<string, string | Uint8Array>) {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(path.join(TMP, "project-"));
  await writeFiles(root, files);
  onTestFinished(async () => {
    await rm(root, { force: true, recursive: true });
  });

  return {
    root,
    write: async (more: Record<string, string | Uint8Array>) => {
      await writeFiles(root, more);
    },
  };
}

function outputs(documents: readonly BuiltDocument[]): ContentValue[] {
  return documents.map((document) => {
    if ("value" in document) {
      return document.value;
    }

    const output: unknown = JSON.parse(document.serialized.json);
    assertContentValue(output);

    return output;
  });
}

const SOURCE = path.join(import.meta.dirname, "..", "src", "index.ts");

function bigEndian(value: number, bytes: number): number[] {
  return Array.from(
    { length: bytes },
    (_, index) => Math.floor(value / 256 ** (bytes - 1 - index)) % 256
  );
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// 8-bit RGBA, no compression, filter or interlace options.
const PNG_FORMAT = [8, 6, 0, 0, 0];

/** The start of a PNG file: enough for its size to be read. */
function png(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    ...PNG_SIGNATURE,
    ...bigEndian(13, 4),
    ...new TextEncoder().encode("IHDR"),
    ...bigEndian(width, 4),
    ...bigEndian(height, 4),
    ...PNG_FORMAT,
    ...bigEndian(0, 4),
  ]);
}

function chunk(type: string, data: readonly number[]): number[] {
  return [
    ...bigEndian(data.length, 4),
    ...new TextEncoder().encode(type),
    ...data,
    ...bigEndian(0, 4),
  ];
}

// Big-endian TIFF with one entry: orientation (274), one short (3), 6 for a quarter turn.
const SIDEWAYS_EXIF = [
  ...new TextEncoder().encode("MM"),
  ...bigEndian(42, 2),
  ...bigEndian(8, 4),
  ...bigEndian(1, 2),
  ...bigEndian(274, 2),
  ...bigEndian(3, 2),
  ...bigEndian(1, 4),
  ...bigEndian(6, 2),
  ...bigEndian(0, 2),
];

/** A PNG with pixels after `textBytes` of text. EXIF turns it a quarter when `sideways`. */
function pngWithPixels(
  width: number,
  height: number,
  { sideways = false, textBytes = 100 } = {}
): Uint8Array {
  return Uint8Array.from([
    ...png(width, height),
    ...chunk(
      "tEXt",
      Array.from({ length: textBytes }, () => 65)
    ),
    ...(sideways ? chunk("eXIf", SIDEWAYS_EXIF) : []),
    ...chunk(
      "IDAT",
      Array.from({ length: 100 }, () => 0)
    ),
  ]);
}

// Start of image, then a baseline frame header.
const JPEG_START = [0xff, 0xd8, 0xff, 0xc0];

function jpeg(width: number, height: number): Uint8Array {
  return Uint8Array.from([
    ...JPEG_START,
    ...bigEndian(17, 2),
    8,
    ...bigEndian(height, 2),
    ...bigEndian(width, 2),
    ...Array.from({ length: 10 }, () => 0),
  ]);
}

export {
  createProject,
  jpeg,
  outputs,
  png,
  pngWithPixels,
  SIDEWAYS_EXIF,
  SOURCE,
};
