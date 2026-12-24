import { mkdir, readdir, readFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { ContentBuilder } from "../src/builder";
import { EnvReads } from "../src/snapshot";
import { createProject, png, SOURCE } from "./project";

const config = `
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

globalThis.tomekitImports = (globalThis.tomekitImports ?? 0) + 1;

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: ({ metadata }) => {
        if (globalThis.tomekitRewrite) {
          writeFileSync(import.meta.dirname + "/content/posts/hello.md", "---\\ntitle: Later\\n---\\n");
        }

        return { metadata: { title: metadata.title + "!" } };
      },
    },
  },
});
`;

const custom = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: {
      loader: {
        load: () => {
          globalThis.tomekitLoads = (globalThis.tomekitLoads ?? 0) + 1;
          return { entries: [{ slug: "one" }] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

function reading(file: string) {
  return `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

globalThis.tomekitImports = (globalThis.tomekitImports ?? 0) + 1;

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: async (_source, { readFile }) => ({
        body: await readFile(${JSON.stringify(file)}, "utf-8"),
      }),
    },
  },
});
`;
}

const imaging = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

globalThis.tomekitImports = (globalThis.tomekitImports ?? 0) + 1;

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts", { files: "*.md" }),
      schema: z.object({ title: z.string() }),
      transform: async ({ metadata }, { image }) => ({
        metadata: { ...metadata, cover: await image("./cover.png") },
      }),
    },
  },
});
`;

declare global {
  var tomekitImports: number | undefined;
  var tomekitLoads: number | undefined;
  var tomekitRewrite: boolean | undefined;
}

const HELLO = "---\ntitle: Hello\n---\n";

async function createSnapshotProject(
  files: Record<string, string | Uint8Array> = {}
) {
  onTestFinished(() => {
    globalThis.tomekitImports = 0;
    globalThis.tomekitLoads = 0;
    globalThis.tomekitRewrite = false;
    vi.unstubAllEnvs();
  });

  const project = await createProject({
    "content/posts/hello.md": HELLO,
    "content/posts/world.md": "---\ntitle: World\n---\n",
    // Its own, so the snapshot never depends on the repo's.
    "package.json": "{}\n",
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "tomekit.config.ts": config,
    ...files,
  });

  // Past the window in which a build treats a file as changed while it ran.
  await wait(50);

  return project;
}

/** A build by a new builder, as each `vite build` runs one, and whether it imported the config. */
async function build(root: string) {
  const imports = globalThis.tomekitImports ?? 0;

  const builder = new ContentBuilder({
    configPath: path.join(root, "tomekit.config.ts"),
    dev: false,
    rebuilds: false,
    root,
  });

  const { code, errors, images, warnings } = await builder.load();

  return {
    code,
    errors: errors.map((error) => error.message),
    images,
    imported: globalThis.tomekitImports !== imports,
    warnings,
  };
}

/** Builds `root`, and checks that the build after it replays it. */
async function record(root: string) {
  const recorded = await build(root);

  await expect(build(root)).resolves.toStrictEqual({
    ...recorded,
    imported: false,
  });

  return recorded;
}

describe("the snapshot in .tomekit", () => {
  it("replays a build where nothing changed, without importing the config", async () => {
    const { root } = await createSnapshotProject();

    const recorded = await record(root);

    expect(recorded.imported).toBe(true);
    await expect(
      readFile(path.join(root, ".tomekit/content.js"), "utf-8")
    ).resolves.toBe(recorded.code);
  });

  it.each([
    ["editing", { "content/posts/hello.md": "---\ntitle: Hallo\n---\n" }],
    ["adding", { "content/posts/later.md": "---\ntitle: Later\n---\n" }],
  ])("rebuilds after %s a content file", async (_, files) => {
    const { root, write } = await createSnapshotProject();
    await record(root);

    await write(files);
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toMatch(/"Hallo!"|"Later!"/u);
  });

  it("rebuilds after adding a content file to a nested folder", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/2026/old.md": "---\ntitle: Old\n---\n",
    });

    await record(root);

    await write({ "content/posts/2026/later.md": "---\ntitle: Later\n---\n" });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"Later!"');
  });

  it("rebuilds after editing a file a transform read", async () => {
    const { root, write } = await createSnapshotProject({
      "snippets/hello.ts": "one",
      "tomekit.config.ts": reading("snippets/hello.ts"),
    });

    await record(root);

    await write({ "snippets/hello.ts": "two!" });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"two!"');
  });

  it("replays a build's images, and rebuilds after an image is replaced", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/cover.png": png(1200, 630),
      "tomekit.config.ts": imaging,
    });

    const recorded = await record(root);

    await write({ "content/posts/cover.png": png(640, 480) });
    const rebuilt = await build(root);

    expect(recorded.images).toStrictEqual(["content/posts/cover.png"]);
    expect(rebuilt).toMatchObject({ imported: true });
    expect(rebuilt.code).toContain('["width"]:640');
  });

  it("never replays a build whose transform read a symlink", async () => {
    const { root } = await createSnapshotProject({
      "elsewhere/hello.ts": "one",
      "tomekit.config.ts": reading("snippets/hello.ts"),
    });

    await mkdir(path.join(root, "snippets"));
    await symlink(
      path.join(root, "elsewhere/hello.ts"),
      path.join(root, "snippets/hello.ts")
    );
    await wait(50);
    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("never replays a build whose transform read a file outside the root", async () => {
    const outside = await createProject({ "hello.ts": "one" });

    const { root } = await createSnapshotProject({
      "tomekit.config.ts": reading(path.join(outside.root, "hello.ts")),
    });

    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("never replays a build with a symlinked content folder", async () => {
    const { root } = await createSnapshotProject({
      "elsewhere/linked.md": "---\ntitle: Linked\n---\n",
    });

    await symlink(
      path.join(root, "elsewhere"),
      path.join(root, "content/posts/linked")
    );
    await wait(50);
    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("rebuilds after a symlinked content folder is retargeted", async () => {
    const { root } = await createSnapshotProject({
      "a/hello.md": "---\ntitle: A\n---\n",
      "b/hello.md": "---\ntitle: B\n---\n",
    });

    const posts = path.join(root, "content/posts");

    await rm(posts, { recursive: true });
    await symlink(path.join(root, "a"), posts);
    await wait(50);
    await build(root);
    await build(root);

    await rm(posts);
    await symlink(path.join(root, "b"), posts);

    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"B!"');
  });

  it("rebuilds after a content folder is replaced by a symlink to older files", async () => {
    const { root } = await createSnapshotProject({
      "elsewhere/hello.md": "---\ntitle: Elsewhere\n---\n",
      "elsewhere/world.md": "---\ntitle: World\n---\n",
    });

    const posts = path.join(root, "content/posts");
    await record(root);

    await rm(posts, { recursive: true });
    await symlink(path.join(root, "elsewhere"), posts);

    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"Elsewhere!"');
  });

  it("never replays a build with a symlinked content file", async () => {
    const { root } = await createSnapshotProject({
      "elsewhere/linked.md": "---\ntitle: Linked\n---\n",
    });

    await symlink(
      path.join(root, "elsewhere/linked.md"),
      path.join(root, "content/posts/linked.md")
    );
    await wait(50);
    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("never replays a build whose config imports a local file", async () => {
    const { root } = await createSnapshotProject({
      "suffix.ts": 'export const suffix = "!";\n',
      "tomekit.config.ts": `import "./suffix.ts";\n${config}`,
    });

    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it.each(["**/.drafts/*.md", "{.drafts,x}/*.md", "[.]drafts/*.md"])(
    "rebuilds after adding a file to a dot folder %s names",
    async (pattern) => {
      const { root, write } = await createSnapshotProject({
        "content/posts/.drafts/old.md": "---\ntitle: Old\n---\n",
        "tomekit.config.ts": config.replace(
          '"content/posts"',
          `"content/posts", { files: ["*.md", ${JSON.stringify(pattern)}] }`
        ),
      });

      await build(root);

      await write({
        "content/posts/.drafts/later.md": "---\ntitle: Later\n---\n",
      });
      const rebuilt = await build(root);

      expect(rebuilt.imported).toBe(true);
      expect(rebuilt.code).toContain('"Later!"');
    }
  );

  it("rebuilds after editing a nested file in a dot folder an extglob names", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/.drafts/nested/hidden.md": "---\ntitle: Old\n---\n",
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        `"content/posts", { files: "@(.drafts|published)/**/*.md" }`
      ),
    });

    await record(root);

    await write({
      "content/posts/.drafts/nested/hidden.md": "---\ntitle: New\n---\n",
    });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"New!"');
  });

  it("never replays stale output after editing a file under a `!`-excluded folder", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/drafts/nested/deep.md": "---\ntitle: Old\n---\n",
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        `"content/posts", { files: ["**/*.md", "!drafts/*"] }`
      ),
    });

    await record(root);

    await write({
      "content/posts/drafts/nested/deep.md": "---\ntitle: New\n---\n",
    });
    const rebuilt = await build(root);
    await rm(path.join(root, ".tomekit"), { recursive: true });

    await expect(build(root)).resolves.toMatchObject({ code: rebuilt.code });
  });

  it("rebuilds after editing a file an absolute pattern loads", async () => {
    const { root, write } = await createSnapshotProject({
      "shared/note.md": "---\ntitle: Old\n---\n",
    });

    await write({
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        `"content/posts", { files: ${JSON.stringify(path.join(root, "shared/*.md"))} }`
      ),
    });
    await wait(50);
    await build(root);

    await write({ "shared/note.md": "---\ntitle: New\n---\n" });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"New!"');
  });

  it("rebuilds after adding a folder a pattern with `..` goes through", async () => {
    const { root } = await createSnapshotProject({
      "content/secret/note.md": "---\ntitle: Secret\n---\n",
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        `"content/posts", { files: "*/../../secret/*.md" }`
      ),
    });

    await build(root);

    await mkdir(path.join(root, "content/posts/nested"));
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"Secret!"');
  });

  it("warns with the current file count after adding a file no pattern matches", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/other/a.txt": "a",
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        '"content/posts", { files: "drafts/*.md" }'
      ),
    });

    await build(root);
    await write({ "content/posts/other/b.txt": "b" });

    await expect(build(root)).resolves.toMatchObject({
      warnings: [expect.stringContaining("4 other files")],
    });
  });

  it("never replays a build with content outside the root", async () => {
    const shared = await createProject({ "posts/hello.md": HELLO });
    const { root, write } = await createSnapshotProject();

    await write({
      "tomekit.config.ts": config.replace(
        '"content/posts"',
        JSON.stringify(path.relative(root, path.join(shared.root, "posts")))
      ),
    });
    await wait(50);
    await build(root);

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("rebuilds after deleting a content file", async () => {
    const { root } = await createSnapshotProject();
    await record(root);

    await rm(path.join(root, "content/posts/hello.md"));
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).not.toContain('"hello"');
  });

  it.each(["tomekit.config.ts", "package.json", "pnpm-lock.yaml"])(
    "rebuilds after %s changes",
    async (file) => {
      const { root, write } = await createSnapshotProject();
      await record(root);

      const source = await readFile(path.join(root, file), "utf-8");
      await write({ [file]: `${source}\n` });

      await expect(build(root)).resolves.toMatchObject({ imported: true });
    }
  );

  it("replays after a variable nothing reads changes", async () => {
    vi.stubEnv("TERM_SESSION_ID", "one");
    const { root } = await createSnapshotProject();
    await record(root);

    vi.stubEnv("TERM_SESSION_ID", "two");

    await expect(build(root)).resolves.toMatchObject({ imported: false });
  });

  it("replays after a variable nothing reads is added", async () => {
    const { root } = await createSnapshotProject();
    await record(root);

    vi.stubEnv("TOMEKIT_UNREAD", "one");

    await expect(build(root)).resolves.toMatchObject({ imported: false });
  });

  it.each([
    [
      "the config reads at its top level",
      config
        .replace(
          "export default",
          'const suffix = process.env.TOMEKIT_SUFFIX ?? "!";\n\nexport default'
        )
        .replace('metadata.title + "!"', "metadata.title + suffix"),
    ],
    [
      "a transform reads",
      config.replace(
        'metadata.title + "!"',
        'metadata.title + (process.env.TOMEKIT_SUFFIX ?? "!")'
      ),
    ],
  ])("rebuilds after a variable %s changes", async (_, source) => {
    vi.stubEnv("TOMEKIT_SUFFIX", "?");

    const { root } = await createSnapshotProject({
      "tomekit.config.ts": source,
    });

    await record(root);

    vi.stubEnv("TOMEKIT_SUFFIX", "?!");

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it.each([
    ["changes", "one"],
    ["is added", undefined],
  ])("rebuilds after a VITE_ variable %s", async (_, before) => {
    vi.stubEnv("VITE_TOMEKIT", before);
    const { root } = await createSnapshotProject();
    await record(root);

    vi.stubEnv("VITE_TOMEKIT", "two");

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("rebuilds after NODE_ENV changes", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { root } = await createSnapshotProject();
    await record(root);

    vi.stubEnv("NODE_ENV", "development");

    await expect(build(root)).resolves.toMatchObject({ imported: true });
  });

  it("leaves process.env as it found it", async () => {
    const { root } = await createSnapshotProject();
    const { env } = process;

    await build(root);

    expect(process.env).toBe(env);
  });

  it("puts process.env back after two builds record at once", () => {
    const { env } = process;
    const first = new EnvReads();
    const second = new EnvReads();

    first.start();
    second.start();
    first.stop();
    second.stop();

    expect(process.env).toBe(env);
  });

  it("keeps the variables the config sets, and replays after", async () => {
    vi.stubEnv("TOMEKIT_SET", "before");
    vi.stubEnv("TOMEKIT_ADDED", undefined);

    const { root } = await createSnapshotProject({
      "tomekit.config.ts": config.replace(
        "export default",
        'process.env.TOMEKIT_SET = "after";\nprocess.env.TOMEKIT_ADDED = "added";\n\nexport default'
      ),
    });

    await expect(record(root)).resolves.toMatchObject({ errors: [] });
    expect(process.env.TOMEKIT_SET).toBe("after");
    expect(process.env.TOMEKIT_ADDED).toBe("added");
  });

  it("rebuilds after a generated file changes", async () => {
    const { root, write } = await createSnapshotProject();
    const recorded = await record(root);

    await write({ ".tomekit/content.js": "export {};\n" });

    await expect(build(root)).resolves.toStrictEqual(recorded);
  });

  it("never replays a build whose content changed while it ran", async () => {
    const { root } = await createSnapshotProject();

    globalThis.tomekitRewrite = true;
    const stale = await build(root);
    globalThis.tomekitRewrite = false;
    const next = await build(root);

    expect(stale.code).toContain('"Hello!"');
    expect(next.code).toContain('"Later!"');
  });

  it("replays a build with file(), and rebuilds after its file is edited", async () => {
    const { root, write } = await createSnapshotProject({
      "data/authors.yaml": "ada:\n  name: Ada\n",
      "tomekit.config.ts": config
        .replace("directory }", "directory, file }")
        .replace(
          "  collections: {",
          `  collections: {
    authors: { loader: file("data/authors.yaml"), schema: z.object({ name: z.string() }) },`
        ),
    });

    await record(root);

    await write({ "data/authors.yaml": "ada:\n  name: Lovelace\n" });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    expect(rebuilt.code).toContain('"Lovelace"');
  });

  it("replays a build with generated modules, and rebuilds after one is deleted", async () => {
    const { root } = await createSnapshotProject({
      "tomekit.config.ts": config
        .replace("directory }", "directory, valueModule }")
        .replace(
          "return { metadata:",
          "return { body: valueModule(metadata.title), metadata:"
        ),
    });

    await record(root);
    const modules = path.join(root, ".tomekit", "modules", "posts");
    const names = await readdir(modules);
    const hello = names.find((name) => name.startsWith("hello."));
    await rm(path.join(modules, String(hello)));
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBe(true);
    await expect(
      readFile(path.join(modules, String(hello)), "utf-8")
    ).resolves.toContain('"Hello"');
  });

  it("runs a loader other than directory() on every build", async () => {
    const { root } = await createSnapshotProject({
      "tomekit.config.ts": custom,
    });

    await build(root);
    await build(root);

    expect(globalThis.tomekitLoads).toBe(2);
  });

  it("reports a build's errors again on the next build", async () => {
    const { root } = await createSnapshotProject({
      "content/posts/broken.md": "---\ntitle: 1\n---\n",
    });

    await build(root);

    await expect(build(root)).resolves.toMatchObject({
      errors: [
        "content/posts/broken.md:2:1: title: Invalid input: expected string, received number",
      ],
      imported: true,
    });
  });
});
