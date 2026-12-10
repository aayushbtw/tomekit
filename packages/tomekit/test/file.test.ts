import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { loadCollection } from "../src/collection";
import { hasStableEntries, isReplayable } from "../src/directory";
import { file } from "../src/file";
import type { FileOptions } from "../src/file";
import { defineCollection } from "../src/index";
import { createProject } from "./project";

const schema = z.strictObject({
  name: z.string(),
  slug: z.string().optional(),
});

async function load(
  files: Record<string, string>,
  filePath = "data/authors.yaml",
  options?: FileOptions
) {
  const { root } = await createProject(files);

  const { documents, errors, warnings } = await loadCollection(
    "authors",
    defineCollection({ loader: file(filePath, options), schema }),
    root
  );

  return {
    documents: documents.map((document) => document.output),
    errors: errors.map((error) => error.message),
    warnings,
  };
}

describe(file, () => {
  it("loads a YAML list, each entry slugged by its `slug`, in file order", async () => {
    await expect(
      load({
        "data/authors.yaml":
          "- slug: grace\n  name: Grace Hopper\n- slug: ada\n  name: Ada Lovelace\n",
      })
    ).resolves.toStrictEqual({
      documents: [
        {
          body: "",
          file: { path: "data/authors.yaml" },
          metadata: { name: "Grace Hopper", slug: "grace" },
          slug: "grace",
        },
        {
          body: "",
          file: { path: "data/authors.yaml" },
          metadata: { name: "Ada Lovelace", slug: "ada" },
          slug: "ada",
        },
      ],
      errors: [],
      warnings: [],
    });
  });

  it("loads a JSON map, each entry slugged by its key", async () => {
    const { documents, errors } = await load(
      {
        "data/authors.json":
          '{\n\t"grace": { "name": "Grace Hopper" },\n\t"ada": { "name": "Ada Lovelace" }\n}\n',
      },
      "data/authors.json"
    );

    expect(errors).toStrictEqual([]);
    expect(documents).toMatchObject([
      { metadata: { name: "Grace Hopper" }, slug: "grace" },
      { metadata: { name: "Ada Lovelace" }, slug: "ada" },
    ]);
  });

  it("loads the whole file as one entry with `single`, slugged by its name", async () => {
    const { documents, errors } = await load(
      { "data/site.yml": "name: My site\n" },
      "data/site.yml",
      { single: true }
    );

    expect(errors).toStrictEqual([]);
    expect(documents).toStrictEqual([
      {
        body: "",
        file: { path: "data/site.yml" },
        metadata: { name: "My site" },
        slug: "site",
      },
    ]);
  });

  it("points a schema error at its key inside the entry, in YAML and JSON flow mappings", async () => {
    await expect(
      load({
        "data/authors.yaml":
          "- slug: ada\n  name: Ada\n- slug: bob\n  name: 3\n",
      })
    ).resolves.toMatchObject({
      errors: [expect.stringMatching(/^data\/authors\.yaml:4:3: name: /u)],
    });

    await expect(
      load(
        {
          "data/authors.json":
            '[{"slug":"ada","name":"Ada"},\n {"slug":"bob","name":3}]',
        },
        "data/authors.json"
      )
    ).resolves.toMatchObject({
      errors: [expect.stringMatching(/^data\/authors\.json:2:16: name: /u)],
    });
  });

  it("reports every problem in the file, and leaves out its entries until they're fixed", async () => {
    await expect(
      load({
        "data/authors.yaml": [
          "- slug: ada",
          "  name: Ada",
          "- name: No slug",
          "- slug: ''",
          "  name: Empty",
          "- just text",
          "- slug: ada",
          "  name: Again",
          "- slug: bob",
          "  name: 3",
          "",
        ].join("\n"),
      })
    ).resolves.toStrictEqual({
      documents: [],
      errors: [
        'data/authors.yaml:3:3: each entry in a list needs a slug, eg "slug: hello". Add one, or key the entries by slug',
        'data/authors.yaml:4:3: slug: must be a non-empty string, eg "hello-world"',
        'data/authors.yaml:6:3: an entry must be keys and values, eg "title: Hello", not a single value',
        'data/authors.yaml:7:3: slug "ada" is already used by the entry on line 1. Change one of them',
        expect.stringMatching(/^data\/authors\.yaml:10:3: name: /u),
      ],
      warnings: [],
    });
  });

  it("reports a map entry that sets its own slug, or isn't keys and values", async () => {
    await expect(
      load({
        "data/authors.yaml":
          "ada:\n  name: Ada\n  slug: lovelace\nbob: [1, 2]\n",
      })
    ).resolves.toMatchObject({
      documents: [],
      errors: [
        "data/authors.yaml:3:3: slug: a map's keys are its slugs, so this entry's slug is \"ada\". Remove this one",
        'data/authors.yaml:4:1: an entry must be keys and values, eg "title: Hello", not a list',
      ],
    });
  });

  it.each([
    [
      "a duplicate map key",
      "ada:\n  name: A\nada:\n  name: B\n",
      ":3:1: duplicated mapping key",
    ],
    [
      "a single value",
      "hello\n",
      ":1:1: a data file must be a list or a map of entries, not a single value",
    ],
  ])("reports %s", async (_, text, error) => {
    const { errors } = await load({ "data/authors.yaml": text });

    expect(errors).toStrictEqual([`data/authors.yaml${error}`]);
  });

  it.each(["", "[]\n", "{}\n"])(
    "warns that a file with no entries, %j, makes the collection empty",
    async (text) => {
      await expect(load({ "data/authors.yaml": text })).resolves.toStrictEqual({
        documents: [],
        errors: [],
        warnings: [
          'authors: file "data/authors.yaml" has no entries, so the collection is empty',
        ],
      });
    }
  );

  it.each([
    [
      "a missing file",
      {},
      "data/authors.yaml",
      'authors: file "data/authors.yaml" does not exist. Create it, or fix the path passed to `file()`',
    ],
    [
      "a directory",
      { "data/authors/a.yaml": "" },
      "data/authors",
      'authors: "data/authors" is a directory, not a file. Load each file in it with `directory("data/authors")`',
    ],
    [
      "a Markdown file",
      { "data/authors.md": "" },
      "data/authors.md",
      'data/authors.md: `file()` reads YAML or JSON (.yaml, .yml, .json), not "authors.md". Load Markdown with `directory()`',
    ],
  ])("reports %s", async (_, files, filePath, error) => {
    const { errors } = await load(files, filePath);

    expect(errors).toStrictEqual([error]);
  });

  it("watches its file, and marks `load` for the builder unless the path leaves the root", () => {
    const { load: inside } = file("data/authors.yaml");
    const { load: outside } = file("../authors.yaml");

    expect([hasStableEntries(inside), isReplayable(inside)]).toStrictEqual([
      true,
      true,
    ]);
    expect(isReplayable(outside)).toBe(false);
  });
});
