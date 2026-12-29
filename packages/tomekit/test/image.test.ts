import { describe, expect, it } from "vite-plus/test";

import { UnsupportedImageError } from "../src/errors";
import { imageOf } from "../src/image";
import { jpeg, png } from "./project";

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
