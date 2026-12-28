import { chmod, symlink, utimes } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { loadCollection } from "../src/collection";
import { directory } from "../src/directory";
import { defineCollection } from "../src/index";
import { Profile } from "../src/profile";
import { createProject } from "./project";

async function project(files: Record<string, string>) {
  const created = await createProject(files);

  return created.root;
}

const posts = defineCollection({
  loader: directory("content/posts"),
  schema: z.object({
    tags: z.array(z.string()).default([]),
    title: z.string(),
  }),
});

function outputs(documents: { output: unknown }[]) {
  return documents.map((document) => document.output);
}

function messages(errors: readonly Error[]) {
  return errors.map((error) => error.message);
}

/** What `directory()` loads from a tree of the names globs treat specially. */
async function loadTree(files: string[]) {
  const root = await project({
    "content/posts/.dot.md": "",
    "content/posts/.hid/f.md": "",
    "content/posts/B.MD": "",
    "content/posts/a.md": "",
    "content/posts/c.Md": "",
    "content/posts/d.mdx": "",
    "content/posts/drafts/h.md": "",
    "content/posts/e.markdown": "",
    "content/posts/notes": "",
    "content/posts/sp ace/i.md": "",
    "content/posts/sub/.e.md": "",
    "content/posts/sub/deep/g.md": "",
    "content/posts/x.md/inner.md": "",
    "content/posts/x.mdx/inner.mdx": "",
    "content/posts/über.md": "",
    "content/posts/üni/ï.md": "",
    // A Kelvin sign, which lowercases to `k`.
    [`content/posts/kelvin.${String.fromCodePoint(0x21_2a)}`]: "",
  });

  const folder = path.join(root, "content/posts");

  await symlink("a.md", path.join(folder, "link.md"));
  await symlink("nowhere.md", path.join(folder, "broken.md"));
  await symlink("sub", path.join(folder, "linkdir"));
  await symlink("sub", path.join(folder, "y.md"));
  await symlink("../a.md", path.join(folder, "sub/lr.md"));

  const { entries, issues = [] } = await directory("content/posts", {
    files,
  }).load({
    collection: "posts",
    dev: false,
    root,
    watch: () => {
      // Nothing to watch in a one-off load.
    },
  });

  return {
    files: entries.map((entry) => entry.file?.path),
    issues: issues.map((issue) => issue.file),
  };
}

function slugged(slug: (file: string) => string) {
  return defineCollection({
    ...posts,
    loader: directory("content/posts", { slug }),
  });
}

function nested(file: string | undefined): boolean {
  return file?.slice("content/posts/".length).includes("/") === true;
}

describe(directory, () => {
  it("builds slug, metadata, body and file, in file path order", async () => {
    const root = await project({
      "content/posts/b.md":
        "---\ntitle: B\ntags:\n  - one\n  - two\n---\n\nBody of B\n",
      "content/posts/nested/a.md": "---\ntitle: A\n---\nBody of A",
    });

    const { documents } = await loadCollection("posts", posts, root);

    expect(outputs(documents)).toStrictEqual([
      {
        body: "\nBody of B\n",
        file: { path: "content/posts/b.md" },
        metadata: { tags: ["one", "two"], title: "B" },
        slug: "b",
      },
      {
        body: "Body of A",
        file: { path: "content/posts/nested/a.md" },
        metadata: { tags: [], title: "A" },
        slug: "nested/a",
      },
    ]);
  });

  it("gives each file's path from the root, however the folder is written", async () => {
    const root = await project({
      "content/posts/nested/a.md": "---\ntitle: A\n---\n",
    });

    const { documents } = await loadCollection(
      "posts",
      defineCollection({ ...posts, loader: directory("./content/posts/") }),
      root
    );

    expect(outputs(documents)).toMatchObject([
      { file: { path: "content/posts/nested/a.md" }, slug: "nested/a" },
    ]);
  });

  it("uses a frontmatter slug over the file name", async () => {
    const root = await project({
      "content/posts/2026-03-27-hello.md":
        "---\ntitle: Hello\nslug: hello\n---\n",
      "content/posts/plain.md": "---\ntitle: Plain\n---\n",
    });

    const { documents } = await loadCollection("posts", posts, root);

    expect(documents.map((document) => document.slug)).toStrictEqual([
      "hello",
      "plain",
    ]);
  });

  it("keeps frontmatter named like a document field inside metadata", async () => {
    const loose = defineCollection({
      loader: directory("content/posts"),
      schema: z.looseObject({ title: z.string() }),
    });

    const root = await project({
      "content/posts/clash.md":
        "---\ntitle: Clash\nbody: mine\nfile: mine\n---\nBody",
    });

    const { documents, warnings } = await loadCollection("posts", loose, root);

    expect(warnings).toStrictEqual([]);
    expect(outputs(documents)).toMatchObject([
      {
        body: "Body",
        file: { path: "content/posts/clash.md" },
        metadata: { body: "mine", file: "mine", title: "Clash" },
      },
    ]);
  });

  it("accepts a file with an empty or missing frontmatter block", async () => {
    const loose = defineCollection({
      loader: directory("content/posts"),
      schema: z.object({}),
    });

    const root = await project({
      "content/posts/empty.md": "---\n---\nOnly body",
      "content/posts/none.md": "No frontmatter",
    });

    const { documents } = await loadCollection("posts", loose, root);

    expect(outputs(documents)).toMatchObject([
      { body: "Only body", metadata: {} },
      { body: "No frontmatter", metadata: {} },
    ]);
  });

  it("loads a file once when any of its patterns matches, whatever their order", async () => {
    const root = await project({
      "content/posts/x.md/a.md": "---\ntitle: A\n---\n",
      "content/posts/x.md/y.md/b.md": "---\ntitle: B\n---\n",
    });

    const overlapping = defineCollection({
      ...posts,
      loader: directory("content/posts", {
        files: ["*.md/*.md/**", "**/*.md/**"],
      }),
    });

    const { documents, errors } = await loadCollection(
      "posts",
      overlapping,
      root
    );

    expect(messages(errors)).toStrictEqual([]);
    expect(documents.map((document) => document.slug)).toStrictEqual([
      "x.md/a",
      "x.md/y.md/b",
    ]);
  });

  it("matches several patterns, and ! patterns leave files out wherever they are in the list", async () => {
    const mixed = defineCollection({
      ...posts,
      loader: directory("content/posts", {
        files: ["!drafts/**", "**/*.md", "**/*.markdown", "!*.draft.md"],
      }),
    });

    const root = await project({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/b.markdown": "---\ntitle: B\n---\n",
      "content/posts/c.draft.md": "---\ntitle: C\n---\n",
      "content/posts/drafts/d.md": "---\ntitle: D\n---\n",
    });

    const { documents } = await loadCollection("posts", mixed, root);

    expect(outputs(documents)).toMatchObject([
      { metadata: { title: "A" } },
      { metadata: { title: "B" } },
    ]);
  });

  it("matches Markdown files anywhere in the directory by default", async () => {
    const root = await project({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/deep/b.md": "---\ntitle: B\n---\n",
      "content/posts/image.png": "not markdown",
    });

    const { documents } = await loadCollection("posts", posts, root);

    expect(outputs(documents)).toMatchObject([
      { metadata: { title: "A" } },
      { metadata: { title: "B" } },
    ]);
  });

  it("loads only files, not folders whose names match", async () => {
    const root = await project({
      "content/posts/archive.md/notes.txt": "text",
      "content/posts/hello.md": "---\ntitle: Hello\n---\n",
    });

    const { documents, errors } = await loadCollection("posts", posts, root);

    expect(messages(errors)).toStrictEqual([]);
    expect(documents.map((document) => document.slug)).toStrictEqual(["hello"]);
  });

  it("loads a symlinked file", async () => {
    const root = await project({
      "content/posts/hello.md": "---\ntitle: Hello\n---\n",
      "shared/linked.md": "---\ntitle: Linked\n---\n",
    });

    await symlink(
      path.join(root, "shared/linked.md"),
      path.join(root, "content/posts/linked.md")
    );

    const { documents } = await loadCollection("posts", posts, root);

    expect(documents.map((document) => document.slug)).toStrictEqual([
      "hello",
      "linked",
    ]);
  });

  it("reports a file it cannot read, and keeps the rest", async () => {
    const root = await project({
      "content/posts/locked.md": "---\ntitle: Locked\n---\n",
      "content/posts/open.md": "---\ntitle: Open\n---\n",
    });

    await chmod(path.join(root, "content/posts/locked.md"), 0o000);

    const { documents, errors } = await loadCollection("posts", posts, root);

    expect(documents.map((document) => document.slug)).toStrictEqual(["open"]);
    expect(messages(errors)).toStrictEqual([
      expect.stringMatching(/^content\/posts\/locked\.md: EACCES: /u),
    ]);
    expect(errors[0]?.cause).toBeInstanceOf(Error);
  });

  it("reports every broken file with its line and column, and keeps the rest", async () => {
    const root = await project({
      "content/posts/bad-yaml.md": "---\ntitle: [unclosed\n---\n",
      "content/posts/fine.md": "---\ntitle: Fine\n---\n",
      "content/posts/no-title.md": "---\ntags:\n  - one\n  - 2\n---\n",
    });

    const { documents, errors } = await loadCollection("posts", posts, root);

    expect(outputs(documents)).toMatchObject([{ metadata: { title: "Fine" } }]);
    expect(messages(errors)).toStrictEqual([
      expect.stringMatching(
        /^content\/posts\/bad-yaml\.md:2:17: unexpected end of the stream/u
      ),
      expect.stringMatching(/^content\/posts\/no-title\.md:4:5: tags\.1: /u),
      expect.stringMatching(/^content\/posts\/no-title\.md:2:1: title: /u),
    ]);
    expect(errors[1]).toMatchObject({
      column: 5,
      file: "content/posts/no-title.md",
      line: 4,
    });
  });

  it("reports a bad slug together with schema errors, and leaves the file out", async () => {
    const root = await project({
      "content/posts/bad.md": '---\nslug: ""\n---\n',
      "content/posts/fine.md": "---\ntitle: Fine\n---\n",
    });

    const { documents, errors } = await loadCollection("posts", posts, root);

    expect(documents.map((document) => document.slug)).toStrictEqual(["fine"]);
    expect(messages(errors)).toStrictEqual([
      expect.stringMatching(/^content\/posts\/bad\.md:2:1: slug: /u),
      expect.stringMatching(/^content\/posts\/bad\.md:2:1: title: /u),
    ]);
  });

  it("points a cached file's slug error at its current line", async () => {
    const created = await createProject({
      "content/posts/a.md": "---\ntitle: A\nslug: same\n---\n",
      "content/posts/b.md": "---\ntitle: B\nslug: same\n---\n",
    });

    const cache = new Map();

    await loadCollection("posts", posts, created.root, {
      cache,
      rebuilds: true,
    });
    await created.write({
      "content/posts/b.md": "---\n\ntitle: B\nslug: same\n---\n",
    });

    const { errors } = await loadCollection("posts", posts, created.root, {
      cache,
      rebuilds: true,
    });

    expect(errors[0]).toMatchObject({ line: 4 });
  });

  it("reuses an unchanged file's document after another file changes", async () => {
    const created = await createProject({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/b.md": "---\ntitle: B\n---\n",
    });

    const transformed: string[] = [];

    const counted = defineCollection({
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: ({ slug }) => {
        transformed.push(slug);

        return {};
      },
    });

    const cache = new Map();

    await loadCollection("posts", counted, created.root, {
      cache,
      rebuilds: true,
    });
    await created.write({ "content/posts/b.md": "---\ntitle: B2\n---\n" });

    const { documents } = await loadCollection("posts", counted, created.root, {
      cache,
      rebuilds: true,
    });

    // Entries load in parallel, so only which ones reran is stable, not their order.
    expect(transformed.toSorted()).toStrictEqual(["a", "b", "b"]);
    expect(outputs(documents)).toMatchObject([
      { metadata: { title: "A" } },
      { metadata: { title: "B2" } },
    ]);
  });

  it("parses only a changed file again when a builder from another copy of tomekit rebuilds", async () => {
    const created = await createProject({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/b.md": "---\ntitle: B\n---\n",
    });

    const loader = directory("content/posts");

    async function parses() {
      const profile = new Profile();

      await loader.load({
        collection: "posts",
        dev: false,
        root: created.root,
        watch: () => undefined,
        [Symbol.for("tomekit.profile")]: profile,
        [Symbol.for("tomekit.rebuilds")]: true,
      });

      return profile.toJSON().phases.find((phase) => phase.name === "parse");
    }

    await parses();
    await created.write({ "content/posts/b.md": "---\ntitle: B2\n---\n" });

    await expect(parses()).resolves.toMatchObject({ reused: 1, runs: 1 });
  });

  it("reloads a file edited without changing its size or mtime", async () => {
    const created = await createProject({
      "content/posts/a.md": "---\ntitle: A\n---\n",
    });

    const file = path.join(created.root, "content/posts/a.md");
    // Whole seconds, so setting it again restores it to the nanosecond.
    await utimes(file, 1000, 1000);

    const loaded = await loadCollection("posts", posts, created.root, {
      rebuilds: true,
    });

    await created.write({ "content/posts/a.md": "---\ntitle: B\n---\n" });
    await utimes(file, 1000, 1000);

    const reloaded = await loadCollection("posts", posts, created.root, {
      rebuilds: true,
    });

    expect(outputs(loaded.documents)).toMatchObject([
      { metadata: { title: "A" } },
    ]);

    expect(outputs(reloaded.documents)).toMatchObject([
      { metadata: { title: "B" } },
    ]);
  });

  it("fails when the directory is missing", async () => {
    const root = await project({});

    const { documents, errors, warnings } = await loadCollection(
      "blogPosts",
      defineCollection({ ...posts, loader: directory("content/post") }),
      root
    );

    expect(documents).toStrictEqual([]);
    expect(warnings).toStrictEqual([]);
    expect(messages(errors)).toStrictEqual([
      'blogPosts: directory "content/post" does not exist. Create it, or fix the path passed to `directory()`',
    ]);
  });

  it("fails when the path is a file, not a directory", async () => {
    const root = await project({ "content/posts.md": "---\ntitle: A\n---\n" });

    const { errors } = await loadCollection(
      "posts",
      defineCollection({ ...posts, loader: directory("content/posts.md") }),
      root
    );

    expect(messages(errors)).toStrictEqual([
      'posts: "content/posts.md" is a file, not a directory. Pass the folder that holds it, eg `directory("content")`',
    ]);
  });

  it("fails with the reason when the directory can't be read", async () => {
    const root = await project({
      "content/posts/a.md": "---\ntitle: A\n---\n",
    });

    await chmod(path.join(root, "content"), 0o000);

    try {
      const { errors } = await loadCollection("posts", posts, root);

      expect(messages(errors)).toStrictEqual([
        expect.stringMatching(
          /^posts: directory "content\/posts" can't be read: EACCES: /u
        ),
      ]);
      expect(errors[0]?.cause).toBeInstanceOf(Error);
    } finally {
      await chmod(path.join(root, "content"), 0o755);
    }
  });

  it("warns when the directory has no files, ignoring dotfiles", async () => {
    const root = await project({ "content/posts/.gitkeep": "" });

    const { errors, warnings } = await loadCollection("posts", posts, root);

    expect(errors).toStrictEqual([]);
    expect(warnings).toStrictEqual([
      'posts: directory "content/posts" has no files, so the collection is empty',
    ]);
  });

  it("warns with a count when files exist but none match", async () => {
    const root = await project({
      "content/posts/a.mdx": "",
      "content/posts/nested/b.txt": "",
    });

    const { errors, warnings } = await loadCollection("posts", posts, root);

    expect(errors).toStrictEqual([]);
    expect(warnings).toStrictEqual([
      'posts: no files in "content/posts" match "**/*.md", but it has 2 other files, so the collection is empty',
    ]);
  });

  it("fails on a slug used by two files, pointing at the one to change", async () => {
    const root = await project({
      "content/posts/a.md": "---\ntitle: A\nslug: same\n---\n",
      "content/posts/b.md": "---\ntitle: B\nslug: same\n---\n",
      "content/posts/same.md": "---\ntitle: Same\n---\n",
    });

    const { documents, errors } = await loadCollection("posts", posts, root);

    expect(documents.map((document) => document.slug)).toStrictEqual(["same"]);
    expect(messages(errors)).toStrictEqual([
      'content/posts/b.md:3:1: slug "same" is already used by content/posts/a.md. Change this file\'s `slug`',
      'content/posts/same.md: slug "same" is already used by content/posts/a.md. Rename this file, or set a different `slug` in its frontmatter',
    ]);
  });

  describe("lists the files fs.glob does", () => {
    it.for([
      { files: ["**/*.md"] },
      { files: ["**/*.md", "**/*.mdx"] },
      { files: ["**/*.MD"] },
      { files: ["**/*.k"] },
    ])("$files", async ({ files }) => {
      // An exclude that leaves nothing out, so `fs.glob` lists the files.
      const globbed = await loadTree([...files, "!no such folder/**"]);

      await expect(loadTree(files)).resolves.toStrictEqual(globbed);
    });

    it("leaves out what ! patterns match", async () => {
      const all = await loadTree(["**/*.md"]);

      expect(all.files).toContain("content/posts/drafts/h.md");
      await expect(loadTree(["**/*.md", "!drafts/**"])).resolves.toStrictEqual({
        ...all,
        files: all.files.filter((file) => file !== "content/posts/drafts/h.md"),
      });
    });

    it("leaves out a folder only with folder/**, since other ! patterns match files", async () => {
      const all = await loadTree(["**/*.md"]);

      expect(all.files).toContain("content/posts/drafts/h.md");
      expect(all.files).toContain("content/posts/x.md/inner.md");
      expect(all.files).toContain("content/posts/a.md");
      await expect(
        loadTree(["**/*.md", "!drafts", "!x.md", "!a.md/"])
      ).resolves.toStrictEqual(all);
      await expect(loadTree(["**/*.md", "!*"])).resolves.toStrictEqual({
        files: all.files.filter(nested),
        issues: all.issues.filter(nested),
      });
    });
  });

  describe("data files", () => {
    const data = defineCollection({
      loader: directory("content/posts", {
        files: ["**/*.yaml", "**/*.yml", "**/*.json"],
      }),
      schema: posts.schema,
    });

    it("loads a YAML or JSON file as metadata, slugged by its `slug` or its path", async () => {
      const root = await project({
        "content/posts/a.yaml": "title: A\ntags: [one]\n",
        "content/posts/b.json": '{ "title": "B", "slug": "bee" }',
        "content/posts/nested/c.yml": "title: C\n",
      });

      const { documents, errors } = await loadCollection("posts", data, root);

      expect(errors).toStrictEqual([]);
      expect(outputs(documents)).toStrictEqual([
        {
          body: "",
          file: { path: "content/posts/a.yaml" },
          metadata: { tags: ["one"], title: "A" },
          slug: "a",
        },
        {
          body: "",
          file: { path: "content/posts/b.json" },
          metadata: { tags: [], title: "B" },
          slug: "bee",
        },
        {
          body: "",
          file: { path: "content/posts/nested/c.yml" },
          metadata: { tags: [], title: "C" },
          slug: "nested/c",
        },
      ]);
    });

    it("points at the key a schema error is about, in JSON flow mappings too", async () => {
      const root = await project({
        "content/posts/a.json": '{"title":"A","tags":["one",2]}',
        "content/posts/b.json": '{\n  "title": 3\n}\n',
        "content/posts/c.yaml": "tags: []\n",
      });

      const { errors } = await loadCollection("posts", data, root);

      expect(messages(errors)).toStrictEqual([
        expect.stringMatching(/^content\/posts\/a\.json:1:28: tags\.1: /u),
        expect.stringMatching(/^content\/posts\/b\.json:2:3: title: /u),
        expect.stringMatching(/^content\/posts\/c\.yaml:1:1: title: /u),
      ]);
    });

    it("reports a data file that isn't keys and values", async () => {
      const root = await project({ "content/posts/a.yaml": "- one\n- two\n" });

      const { errors } = await loadCollection("posts", data, root);

      expect(messages(errors)).toStrictEqual([
        'content/posts/a.yaml:1:1: a data file must be keys and values, eg "title: Hello", not a list',
        expect.stringMatching(/^content\/posts\/a\.yaml:1:1: title: /u),
      ]);
    });
  });

  it("reports a file it can't read by its extension, and loads the rest", async () => {
    const root = await project({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/notes.txt": "title: Notes",
    });

    const { documents, errors } = await loadCollection(
      "posts",
      defineCollection({
        ...posts,
        loader: directory("content/posts", { files: "*" }),
      }),
      root
    );

    expect(documents.map((document) => document.slug)).toStrictEqual(["a"]);
    expect(messages(errors)).toStrictEqual([
      'content/posts/notes.txt: `directory()` reads Markdown (.md, .markdown, .mdx) and data files (.yaml, .yml, .json), not "notes.txt". Leave it out with a `!` pattern in `files`',
    ]);
  });

  describe("slug", () => {
    it("makes the slug of each file without a frontmatter `slug` from its path", async () => {
      const root = await project({
        "content/posts/2026-01-01-hello.md": "---\ntitle: Hello\n---\n",
        "content/posts/guides/index.md": "---\ntitle: Guides\n---\n",
        "content/posts/kept.md": "---\ntitle: Kept\nslug: mine\n---\n",
      });

      const seen: string[] = [];

      const { documents } = await loadCollection(
        "posts",
        slugged((file) => {
          seen.push(file);

          return file
            .replace(/^\d{4}-\d{2}-\d{2}-/u, "")
            .replace(/\.md$/u, "")
            .replace(/\/index$/u, "");
        }),
        root
      );

      expect(documents.map((document) => document.slug)).toStrictEqual([
        "hello",
        "guides",
        "mine",
      ]);
      expect(seen.toSorted()).toStrictEqual([
        "2026-01-01-hello.md",
        "guides/index.md",
      ]);
    });

    it("reports a file whose `slug` is empty, and leaves it out", async () => {
      const root = await project({
        "content/posts/a.md": "---\ntitle: A\n---\n",
      });

      const { documents, errors } = await loadCollection(
        "posts",
        slugged(() => ""),
        root
      );

      expect(documents).toStrictEqual([]);
      expect(messages(errors)).toStrictEqual([
        'content/posts/a.md: `slug` returned "" for this file, but a slug must be a non-empty string. Fix the `slug` option of `directory()`',
      ]);
    });
  });

  it("watches its patterns, even before its directory exists", async () => {
    const watched: unknown[] = [];

    await directory("content/posts", {
      files: ["*.md", "!drafts/**", "**/*.mdx"],
    }).load({
      collection: "posts",
      dev: true,
      root: import.meta.dirname,
      watch: (patterns) => {
        watched.push(patterns);
      },
    });

    expect(watched).toStrictEqual([
      [
        "content/posts/*.md",
        "!content/posts/drafts/**",
        "content/posts/**/*.mdx",
      ],
    ]);
  });
});
