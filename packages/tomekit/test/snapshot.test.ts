import { readFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { ContentBuilder } from "../src/builder";
import { createProject, SOURCE } from "./project";

const config = `
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};
import { suffix } from "./suffix.ts";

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

        return { metadata: { title: metadata.title + suffix } };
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

declare global {
  var tomekitImports: number | undefined;
  var tomekitLoads: number | undefined;
  var tomekitRewrite: boolean | undefined;
}

const HELLO = "---\ntitle: Hello\n---\n";

async function createSnapshotProject(files: Record<string, string> = {}) {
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
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "suffix.ts": 'export const suffix = "!";\n',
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

  const { code, errors, warnings } = await builder.load();

  return {
    code,
    errors: errors.map((error) => error.message),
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

    expect(recorded.imported).toBeTruthy();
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

    expect(rebuilt.imported).toBeTruthy();
    expect(rebuilt.code).toMatch(/"Hallo!"|"Later!"/u);
  });

  it("rebuilds after adding a content file to a nested folder", async () => {
    const { root, write } = await createSnapshotProject({
      "content/posts/2026/old.md": "---\ntitle: Old\n---\n",
    });

    await record(root);

    await write({ "content/posts/2026/later.md": "---\ntitle: Later\n---\n" });
    const rebuilt = await build(root);

    expect(rebuilt.imported).toBeTruthy();
    expect(rebuilt.code).toContain('"Later!"');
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

    expect(rebuilt.imported).toBeTruthy();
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

    expect(rebuilt.imported).toBeTruthy();
    expect(rebuilt.code).toContain('"Elsewhere!"');
  });

  it.each([
    ["settings", "settings"],
    ["a nested folder", "lib/b/link"],
  ])(
    "rebuilds after a symlinked %s the config imports through is retargeted",
    async (_, link) => {
      const { root } = await createSnapshotProject({
        "lib/b/keep.ts": "",
        "original/suffix.ts": 'export const suffix = " A";\n',
        "retargeted/suffix.ts": 'export const suffix = " B";\n',
        "tomekit.config.ts": config.replace(
          "./suffix.ts",
          `./${link}/suffix.ts`
        ),
      });
      const at = path.join(root, link);

      await symlink(path.join(root, "original"), at);
      await wait(50);
      await build(root);
      await build(root);

      await rm(at);
      await symlink(path.join(root, "retargeted"), at);

      const rebuilt = await build(root);

      expect(rebuilt.imported).toBeTruthy();
      expect(rebuilt.code).toContain('"Hello B"');
    }
  );

  it.each([
    ["content", '"content/posts"', "posts"],
    ["a module the config imports", '"./suffix.ts"', "suffix.ts"],
  ])("never replays a build with %s outside the root", async (_, from, to) => {
    const shared = await createProject({
      "posts/hello.md": HELLO,
      "suffix.ts": 'export const suffix = "!";\n',
    });
    const { root, write } = await createSnapshotProject();

    await write({
      "tomekit.config.ts": config.replace(
        from,
        JSON.stringify(path.relative(root, path.join(shared.root, to)))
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

    expect(rebuilt.imported).toBeTruthy();
    expect(rebuilt.code).not.toContain('"hello"');
  });

  it.each(["tomekit.config.ts", "suffix.ts", "pnpm-lock.yaml"])(
    "rebuilds after %s changes",
    async (file) => {
      const { root, write } = await createSnapshotProject();
      await record(root);

      const source = await readFile(path.join(root, file), "utf-8");
      await write({ [file]: `${source}\n` });

      await expect(build(root)).resolves.toMatchObject({ imported: true });
    }
  );

  it("rebuilds after an environment variable changes", async () => {
    vi.stubEnv("TOMEKIT_SNAPSHOT_TEST", "one");
    const { root } = await createSnapshotProject();
    await record(root);

    vi.stubEnv("TOMEKIT_SNAPSHOT_TEST", "two");

    await expect(build(root)).resolves.toMatchObject({ imported: true });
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
