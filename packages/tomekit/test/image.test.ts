import { describe, expect, it } from "vite-plus/test";

import { UnsupportedImageError } from "../src/errors";
import { imageOf, imageOfHead } from "../src/image";
import { jpeg, png, sidewaysPng } from "./project";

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

/** An AVIF with a thumbnail before the image its primary item names, which is turned a quarter. */
function avifWithThumbnail(): Uint8Array {
  const sizes = [
    ...box("ispe", u32(0), u32(8), u32(4)),
    ...box("ispe", u32(0), u32(64), u32(32)),
    ...box("irot", [1]),
  ];

  // Item 1 has property 1, and item 2 has properties 2 and 3.
  const associations = [0, 1, 1, 1, 0, 2, 2, 2, 3];

  return Uint8Array.from([
    ...box("ftyp", new TextEncoder().encode("avif"), u32(0)),
    ...box(
      "meta",
      u32(0),
      box("pitm", u32(0), [0, 2]),
      box("iprp", box("ipco", sizes), box("ipma", u32(0), u32(2), associations))
    ),
    ...box("mdat", new Uint8Array(2000)),
  ]);
}

function svg(attributes: string): Uint8Array {
  return new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}></svg>`
  );
}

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
    ]).toStrictEqual([
      { format: "png", height: 630, src: "content/cover.png", width: 1200 },
      { format: "jpg", height: 600, src: "content/cover.JPEG", width: 800 },
      { format: "svg", height: 20, src: "content/logo.svg", width: 40 },
      { format: "avif", height: 32, src: "content/hero.avif", width: 64 },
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

describe(imageOfHead, () => {
  it.each([
    ["a PNG that EXIF turns", sidewaysPng(1200, 630), "a.png"],
    ["a JPEG", jpeg(800, 600), "a.jpg"],
    ["an AVIF with a thumbnail", avifWithThumbnail(), "a.avif"],
    [
      "an SVG after a comment that holds a tag",
      new TextEncoder().encode(
        `<!-- <svg " --><svg viewBox="0 0 40 20"></svg>"${" ".repeat(2000)}>`
      ),
      "a.svg",
    ],
  ])("never gives %s another size than the whole file", (_, bytes, file) => {
    const whole = imageOf(bytes, `./${file}`, file);

    const heads = Array.from({ length: bytes.length }, (_value, length) =>
      imageOfHead(Buffer.from(bytes.subarray(0, length)), `./${file}`, file)
    );

    const sizes = heads.filter((image) => image !== undefined);

    expect(sizes).toStrictEqual(sizes.map(() => whole));
  });
});
