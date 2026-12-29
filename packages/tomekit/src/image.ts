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

/** Whether the pixels start within `head`, after no EXIF chunk that could turn them. A PNG's EXIF chunk always comes before its pixels. */
function isPngSettled(head: Buffer): boolean {
  let offset = 8;

  while (offset + 8 <= head.length) {
    const type = head.toString("latin1", offset + 4, offset + 8);

    if (type === "IDAT" || type === "eXIf") {
      return type === "IDAT";
    }

    // The chunk's length, plus its length, type and checksum fields.
    offset += head.readUInt32BE(offset) + 12;
  }

  return false;
}

/** Whether the whole file must have the size image-size read from `head`. */
function isSettled(head: Buffer, format: ImageInfo["format"]): boolean {
  switch (format) {
    // Read from fixed offsets, or for a JPEG segment by segment up to the size, which fails when `head` ends before it.
    case "gif":
    case "jpg":
    case "webp": {
      return true;
    }

    case "png": {
      return isPngSettled(head);
    }

    // An AVIF's rotation, or an SVG's root tag, can come after `head` without image-size failing.
    default: {
      return false;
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
