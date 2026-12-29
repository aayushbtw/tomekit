import { describe, expect, it } from "vite-plus/test";

import { UnsupportedImageError } from "../src/errors";
import { imageOf, imageOfHead } from "../src/image";
import { jpeg, png, pngWithPixels, SIDEWAYS_EXIF } from "./project";

function u32(value: number): number[] {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256);
}

function box(type: string, ...payload: (number[] | Uint8Array)[]): number[] {
  const bytes = payload.flatMap((part) => [...part]);

  return [
    ...u32(8 + bytes.length),
    ...new TextEncoder().encode(type),
    ...bytes,
  ];
}

/** An AVIF or HEIC container with one image, turned a quarter when `turned`. */
function heif(
  brand: string,
  width: number,
  height: number,
  { turned = false } = {}
): Uint8Array {
  const properties = [
    ...(turned ? box("irot", [1]) : []),
    ...box("ispe", u32(0), u32(width), u32(height)),
  ];

  return Uint8Array.from([
    ...box("ftyp", new TextEncoder().encode(brand), u32(0)),
    ...box("meta", u32(0), box("iprp", box("ipco", properties))),
  ]);
}

/** A JPEG with `segments` between its start and its size. */
function jpegWith(...segments: number[][]): Uint8Array {
  const image = jpeg(800, 600);

  return Uint8Array.from([
    ...image.subarray(0, 2),
    ...segments.flat(),
    ...image.subarray(2),
    ...Array.from({ length: 200 }, () => 0),
  ]);
}

function segment(marker: number, data: readonly number[]): number[] {
  return [0xff, marker, ...u32(data.length + 2).slice(2), ...data];
}

// With a thumbnail of another size.
const EXIF_SEGMENT = segment(0xe1, [
  ...new TextEncoder().encode("Exif\0\0"),
  ...SIDEWAYS_EXIF,
  ...jpeg(160, 120),
]);

const COLOR_PROFILE = segment(
  0xe2,
  Array.from({ length: 300 }, () => 1)
);

// A 32 x 16 image in each kind of WebP.
const LOSSY = [0, 0, 0, 0x9d, 0x01, 0x2a, 32, 0, 16, 0];
const LOSSLESS = [0x2f, 0x1f, 0xc0, 0x03, 0];
const EXTENDED = [0x08, 0, 0, 0, 31, 0, 0, 15, 0, 0];

/** A WebP whose first chunk is `type`, with `fields` as its data and an EXIF chunk that turns it at the end. */
function webp(type: string, fields: readonly number[]): Uint8Array {
  return Uint8Array.from([
    ...new TextEncoder().encode("RIFF"),
    ...u32(0),
    ...new TextEncoder().encode(`WEBP${type}`),
    fields.length,
    0,
    0,
    0,
    ...fields,
    ...new TextEncoder().encode("EXIF"),
    SIDEWAYS_EXIF.length,
    0,
    0,
    0,
    ...SIDEWAYS_EXIF,
  ]);
}

function svg(attributes: string): Uint8Array {
  return new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}></svg>`
  );
}

/** The start of a file: enough for its size to be read. */
function start(signature: string, fields: number[]): Uint8Array {
  return Uint8Array.from([...new TextEncoder().encode(signature), ...fields]);
}

const GIF_FIELDS = [32, 0, 16, 0];

// The chunk's length, its flags, then one less than the width and the height.
const WEBP_FIELDS = [10, 0, 0, 0, 0, 0, 0, 0, 31, 0, 0, 15, 0, 0];

function size(bytes: Uint8Array, file: string) {
  const { format, height, src, width } = imageOf(bytes, `./${file}`, file);

  return { format, height, src, width };
}

describe(imageOf, () => {
  it("reads the size and format of each image a browser shows", () => {
    expect([
      size(png(1200, 630), "content/cover.png"),
      size(jpeg(800, 600), "content/cover.JPEG"),
      size(svg('viewBox="0 0 40 20"'), "content/logo.svg"),
      size(heif("avif", 64, 32), "content/hero.avif"),
      size(start("GIF89a", GIF_FIELDS), "content/loop.gif"),
      size(start("RIFF\0\0\0\0WEBPVP8X", WEBP_FIELDS), "content/photo.webp"),
    ]).toStrictEqual([
      { format: "png", height: 630, src: "content/cover.png", width: 1200 },
      { format: "jpg", height: 600, src: "content/cover.JPEG", width: 800 },
      { format: "svg", height: 20, src: "content/logo.svg", width: 40 },
      { format: "avif", height: 32, src: "content/hero.avif", width: 64 },
      { format: "gif", height: 16, src: "content/loop.gif", width: 32 },
      { format: "webp", height: 16, src: "content/photo.webp", width: 32 },
    ]);
  });

  it("swaps width and height for an image its metadata turns sideways", () => {
    expect(
      size(heif("avif", 64, 32, { turned: true }), "hero.avif")
    ).toMatchObject({ height: 64, width: 32 });
  });

  it.each([
    ["HEIC, which browsers don't show", heif("heic", 64, 32), "photo.avif"],
    ["an SVG without a size", svg(""), "logo.svg"],
    ["bytes that are no image", new TextEncoder().encode("hello"), "a.png"],
    ["a file the bundler won't treat as an image", png(1, 1), "cover.txt"],
  ])("fails on %s", (_, bytes, file) => {
    expect(() => imageOf(bytes, `./${file}`, file)).toThrow(
      new UnsupportedImageError(`./${file}`, file)
    );
  });
});

function headsOf(bytes: Uint8Array, file: string) {
  return Array.from({ length: bytes.length }, (_, length) =>
    imageOfHead(Buffer.from(bytes.subarray(0, length)), `./${file}`, file)
  ).filter((image) => image !== undefined);
}

// These also catch an image-size upgrade that reads more of a file, eg a WebP's EXIF chunk, or guesses from part of one.
describe(imageOfHead, () => {
  it.each([
    ["a GIF", new TextEncoder().encode(`GIF89a${" ".repeat(50)}`), "a.gif"],
    ["a JPEG", jpegWith(COLOR_PROFILE), "a.jpg"],
    ["a JPEG that EXIF turns", jpegWith(EXIF_SEGMENT, COLOR_PROFILE), "a.jpg"],
    [
      "a JPEG with EXIF after its size",
      Uint8Array.from([...jpegWith(COLOR_PROFILE), ...EXIF_SEGMENT]),
      "a.jpg",
    ],
    ["a PNG", pngWithPixels(1200, 630), "a.png"],
    [
      "a PNG with EXIF after its pixels",
      Uint8Array.from([
        ...pngWithPixels(1200, 630),
        ...u32(SIDEWAYS_EXIF.length),
        ...new TextEncoder().encode("eXIf"),
        ...SIDEWAYS_EXIF,
        ...u32(0),
      ]),
      "a.png",
    ],
    ["a lossy WebP", webp("VP8 ", LOSSY), "a.webp"],
    ["a lossless WebP", webp("VP8L", LOSSLESS), "a.webp"],
    ["an extended WebP", webp("VP8X", EXTENDED), "a.webp"],
  ])("gives %s its size from the start, never another", (_, bytes, file) => {
    const whole = imageOf(bytes, `./${file}`, file);
    const heads = headsOf(bytes, file);

    expect(heads.length).toBeGreaterThan(0);
    expect(heads).toStrictEqual(heads.map(() => whole));
  });

  it.each([
    [
      "a PNG that EXIF turns",
      pngWithPixels(1200, 630, { sideways: true }),
      "a.png",
    ],
    ["an AVIF", heif("avif", 64, 32, { turned: true }), "a.avif"],
    ["an SVG", svg('viewBox="0 0 40 20"'), "a.svg"],
  ])("never tells the size of %s from its start", (_, bytes, file) => {
    expect(headsOf(bytes, file)).toStrictEqual([]);
  });
});
