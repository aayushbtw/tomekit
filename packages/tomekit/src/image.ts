import path from "node:path";

import { imageSize } from "image-size";

import { UnsupportedImageError } from "./errors";
import { isPlainObject } from "./value";

const IMAGE_PATH = Symbol("tomekit.imagePath");

/**
 * An image a transform read with `image()`, as pages receive it.
 *
 * @example
 * ```ts
 * posts.get("hello").metadata.cover // { src: "/assets/cover-3f2a.jpg", width: 1200, height: 630, format: "jpg" }
 * ```
 */
interface ImageInfo {
  /** The file's format, read from its bytes. */
  format: "avif" | "gif" | "jpg" | "png" | "svg" | "webp";
  /** In CSS pixels as displayed, so a JPEG that EXIF rotates sideways has its width and height swapped. */
  height: number;
  /** The URL your bundler gives the file, eg `/assets/cover-3f2a.jpg`; in dev the file's path from the root, and outside Vite (`tomekit/register`, Bun) its absolute path. */
  src: string;
  /** In CSS pixels as displayed, so a JPEG that EXIF rotates sideways has its width and height swapped. */
  width: number;
}

/** An image as a transform returns it: `src` is the file's path from the root until the generated module imports it. */
interface PathedImage extends ImageInfo {
  /** Relative to the project root, with `/` separators. */
  readonly [IMAGE_PATH]: string;
}

// The bundler decides what to do with an import by its extension.
const EXTENSIONS = new Set([
  ".avif",
  ".gif",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".webp",
]);

// HEIF and HEIC share AVIF's container, and browsers don't show them.
const FORMATS = new Map<string, ImageInfo["format"]>([
  ["avif", "avif"],
  ["gif", "gif"],
  ["jpg", "jpg"],
  ["png", "png"],
  ["svg", "svg"],
  ["webp", "webp"],
]);

/** Whether a value is an image from `image()` whose `src` is still its path. One whose `src` a transform replaced is plain data. */
function isImage(value: unknown): value is PathedImage {
  return (
    isPlainObject(value) &&
    IMAGE_PATH in value &&
    "src" in value &&
    value.src === value[IMAGE_PATH]
  );
}

function imagePathOf(image: PathedImage): string {
  return image[IMAGE_PATH];
}

function withImagePath<TFields extends object>(
  fields: TFields,
  file: string
): TFields {
  return { ...fields, [IMAGE_PATH]: file };
}

interface Box {
  end: number;
  start: number;
}

/** A PNG chunk and an ISO box both start with a 4-byte length, then a 4-byte type. */
function typeAt(head: Buffer, offset: number): string {
  return head.toString("latin1", offset + 4, offset + 8);
}

function boxIn(
  head: Buffer,
  type: string,
  start: number,
  end: number
): Box | undefined {
  let offset = start;

  while (offset + 8 <= end) {
    const next = offset + head.readUInt32BE(offset);

    // A length below 8 is an extended or open-ended box, which image-size measures against the end of the file.
    if (next < offset + 8 || next > end) {
      return undefined;
    }

    if (typeAt(head, offset) === type) {
      return { end: next, start: offset };
    }

    offset = next;
  }

  return undefined;
}

/** Whether `head` holds everything that can turn a PNG: its EXIF chunk, or the pixels no EXIF chunk came before. */
function isPngSettled(head: Buffer): boolean {
  let offset = 8;

  while (offset + 8 <= head.length) {
    const type = typeAt(head, offset);

    if (type === "IDAT" || type === "IEND") {
      return true;
    }

    if (type === "eXIf") {
      const exif = offset + 8;
      const little = head.toString("latin1", exif, exif + 2) === "II";

      const directory =
        exif +
        (little ? head.readUInt32LE(exif + 4) : head.readUInt32BE(exif + 4));

      const entries = little
        ? head.readUInt16LE(directory)
        : head.readUInt16BE(directory);

      return directory + 2 + entries * 12 <= head.length;
    }

    offset += 12 + head.readUInt32BE(offset);
  }

  return false;
}

/** Whether `head` holds every box an AVIF's size and rotation come from. */
function isAvifSettled(head: Buffer): boolean {
  const meta = boxIn(head, "meta", 0, head.length);

  if (meta === undefined) {
    return false;
  }

  const primary = boxIn(head, "pitm", meta.start + 12, meta.end);
  const properties = boxIn(head, "iprp", meta.start + 12, meta.end);

  const container =
    properties && boxIn(head, "ipco", properties.start + 8, properties.end);

  const associations =
    properties &&
    container &&
    boxIn(head, "ipma", container.end, properties.end);

  if (primary === undefined || associations === undefined) {
    return false;
  }

  // image-size reads as many entries as the box claims, also past its end. One takes at most 515 bytes.
  const entries = head.readUInt32BE(associations.start + 12);

  return associations.start + 16 + entries * 515 <= head.length;
}

/** Whether the whole file has the size image-size read from `head`. It skips what a cut-off file lacks without an error, eg a late EXIF chunk. */
function isSettled(head: Buffer, format: ImageInfo["format"]): boolean {
  switch (format) {
    case "avif": {
      return isAvifSettled(head);
    }

    case "png": {
      return isPngSettled(head);
    }

    // The root tag can start in a comment that `head` cuts off.
    case "svg": {
      return false;
    }

    // Read from fixed offsets, or for a JPEG marker by marker up to the size, which fails when `head` is too short.
    default: {
      return true;
    }
  }
}

/**
 * The image in `bytes`. Throws `UnsupportedImageError` when its size can't be
 * read or browsers don't show it.
 *
 * @param request - What was passed to `image()`.
 * @param file - Where `request` resolved, relative to the root, with `/` separators.
 */
function imageOf(
  bytes: Uint8Array,
  request: string,
  file: string
): PathedImage {
  if (!EXTENSIONS.has(path.extname(file).toLowerCase())) {
    throw new UnsupportedImageError(request, file);
  }

  let size: ReturnType<typeof imageSize>;

  try {
    size = imageSize(bytes);
  } catch (error) {
    throw new UnsupportedImageError(request, file, error);
  }

  const format = FORMATS.get(size.type ?? "");
  const { height, orientation, width } = size;

  if (
    format === undefined ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    throw new UnsupportedImageError(request, file);
  }

  // EXIF orientations 5 to 8 turn the image a quarter, so it displays with its sides swapped.
  const sideways = orientation !== undefined && orientation >= 5;

  return {
    format,
    height: sideways ? width : height,
    src: file,
    width: sideways ? height : width,
    [IMAGE_PATH]: file,
  };
}

/** The image in a file that starts with `head`, or `undefined` when only the whole file can tell. */
function imageOfHead(
  head: Buffer,
  request: string,
  file: string
): PathedImage | undefined {
  try {
    const image = imageOf(head, request, file);

    return isSettled(head, image.format) ? image : undefined;
  } catch {
    return undefined;
  }
}

export {
  type ImageInfo,
  imageOf,
  imageOfHead,
  imagePathOf,
  isImage,
  type PathedImage,
  withImagePath,
};
