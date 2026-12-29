import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { apiReference } from "#/lib/api-reference";

let workspace = "";

async function writePackage(files: Record<string, string>) {
  const empty = Object.fromEntries(
    ["index", "content", "content-modules", "vite"].flatMap((entry) => [
      [`dist/${entry}.d.mts`, "export {};\n"],
      [`src/${entry}.ts`, "export {};\n"],
    ])
  );

  await Promise.all(
    Object.entries({ ...empty, ...files }).map(async ([name, code]) => {
      const file = path.join(workspace, "packages/tomekit", name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, code);
    })
  );
}

function pageBody(slug: string) {
  const { items } = apiReference(path.join(workspace, "apps/docs"));

  return items.find((item) => item.slug === slug)?.body;
}

const optionsBuild = (doc: string) =>
  `interface Options {\n  /**\n${doc}\n   */\n  value?: string;\n}\nexport { type Options };\n`;

const optionsSource = "interface Options {\n  value?: string;\n}\n";

describe(apiReference, () => {
  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), "api-reference-"));
  });

  afterEach(async () => {
    await rm(workspace, { force: true, recursive: true });
  });

  it("links an export and its members to the module its entry point exports it from", async () => {
    await writePackage({
      "dist/index.d.mts":
        'import { t as BrokenError } from "./errors-a1b2.mjs";\nexport { BrokenError };\n',
      "dist/errors-a1b2.d.mts":
        "declare class BrokenError extends Error {\n  code: string;\n}\nexport { BrokenError as t };\n",
      "src/errors/broken-error.ts":
        'class BrokenError extends Error {\n  code = "broken";\n}\n\nexport { BrokenError };\n',
      "src/errors/index.ts": 'export { BrokenError } from "./broken-error";\n',
      "src/index.ts": 'export { BrokenError } from "./errors";\n',
      "src/unexported-namesake.ts":
        "class BrokenError {}\n\nexport { BrokenError };\n",
    });

    const body = pageBody("api-tomekit/classes/BrokenError");

    const file =
      "https://github.com/aayushbtw/tomekit/blob/main/packages/tomekit/src/errors/broken-error.ts";

    expect(body).toContain(
      `Defined in: [errors/broken-error.ts:1](${file}#L1)`
    );
    expect(body).toContain(
      `Defined in: [errors/broken-error.ts:2](${file}#L2)`
    );
  });

  it("documents an export that the build re-exports from another file", async () => {
    await writePackage({
      "dist/index.d.mts": 'export { Options } from "./options-a1b2.mjs";\n',
      "dist/options-a1b2.d.mts": optionsBuild("   * A value."),
      "src/index.ts": `${optionsSource}\nexport { type Options };\n`,
    });

    expect(pageBody("api-tomekit/interfaces/Options")).toContain("A value.");
  });

  it("throws when an export has no declaration in the source", async () => {
    await writePackage({
      "dist/index.d.mts": optionsBuild("   * A value."),
    });

    expect(() => pageBody("api-tomekit/interfaces/Options")).toThrow(
      "tomekit exports Options, but its declaration can't be found from src/index.ts"
    );
  });

  it.each([
    ['"tomekit.config.ts"', 'Default: `"tomekit.config.ts"`'],
    [
      "the path without its extension, eg `guides/setup`",
      "Default: the path without its extension, eg `guides/setup`",
    ],
  ])("shows a default of %s as %s", async (value, expected) => {
    await writePackage({
      "dist/index.d.mts": optionsBuild(`   * @default ${value}`),
      "src/index.ts": `${optionsSource}\nexport { type Options };\n`,
    });

    expect(
      pageBody("api-tomekit/interfaces/Options")?.trimEnd().split("\n").at(-1)
    ).toBe(expected);
  });

  it("shows a glob in an example without its comment escape, and keeps a regex's", async () => {
    await writePackage({
      "dist/index.d.mts": optionsBuild(
        '   * @example\n   * ```ts\n   * directory("posts", { files: "**\\/*.md", slug: /\\/index$/u })\n   * ```'
      ),
      "src/index.ts": `${optionsSource}\nexport { type Options };\n`,
    });

    expect(pageBody("api-tomekit/interfaces/Options")).toContain(
      'directory("posts", { files: "**/*.md", slug: /\\/index$/u })'
    );
  });
});
