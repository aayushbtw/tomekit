import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { run } from "../src/cli";
import type { CliLogger } from "../src/cli";
import { createProject, SOURCE } from "./project";

const config = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
    },
  },
});
`;

const reading = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: async (_source, { readFile }) => ({
        body: await readFile("snippets/deep/hello.ts", "utf-8").catch(() => "none"),
      }),
    },
  },
});
`;

const gatedConfig = `
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: {
        load: async ({ root, watch }) => {
          watch("data/*.json");
          const slug = await readFile(path.join(root, "data/slug.json"), "utf-8");
          globalThis.tomekitStarted = true;
          await globalThis.tomekitGate;
          return { entries: [{ slug: JSON.parse(slug) }] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

const counting = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: () => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;
        return { body: \`run \${globalThis.tomekitTransforms}\` };
      },
    },
  },
});
`;

const HELLO = "---\ntitle: Hello\n---\n";

async function setupCounting() {
  globalThis.tomekitTransforms = 0;
  onTestFinished(() => {
    globalThis.tomekitTransforms = 0;
  });

  return await setup({
    "content/posts/hello.md": HELLO,
    "tomekit.config.ts": counting,
  });
}

async function builtCode(root: string) {
  return await readFile(path.join(root, ".tomekit", "content.js"), "utf-8");
}

function recorder() {
  const lines: string[] = [];

  function record(message: string) {
    lines.push(message);
  }

  const logger: CliLogger = { error: record, info: record, warn: record };

  return { lines, logger };
}

async function setup(files: Record<string, string>) {
  const project = await createProject({
    "tomekit.config.ts": config,
    ...files,
  });

  return project;
}

interface Posts {
  slugs: () => readonly string[];
}

function hasPosts(module: unknown): module is { posts: Posts } {
  // A module namespace has no prototype, so `instanceof Object` is false for it.
  return "posts" in new Object(module);
}

// Evaluated by Node, not Vite, as a script outside the plugin would.
async function importModule(root: string) {
  const code = await readFile(
    path.join(root, ".tomekit", "content.js"),
    "utf-8"
  );

  const module: unknown = await import(
    /* @vite-ignore */
    `data:text/javascript,${encodeURIComponent(code)}`
  );

  if (!hasPosts(module)) {
    throw new Error(".tomekit/content.js has no posts export");
  }

  return module.posts;
}

describe("tomekit build", () => {
  it("writes a module that serves the collections, and its types", async () => {
    const { root } = await setup({ "content/posts/hello.md": HELLO });
    const { lines, logger } = recorder();

    await expect(run(["build"], { logger, root })).resolves.toBe(0);

    const content = await importModule(root);

    expect(content.slugs()).toStrictEqual(["hello"]);
    await expect(
      readFile(path.join(root, ".tomekit", "content.d.ts"), "utf-8")
    ).resolves.toContain('  "posts": "hello";');
    expect(lines.join("\n")).toContain("[tomekit] built .tomekit/content.js");
  });

  it("fails with every broken file", async () => {
    const { root } = await setup({
      "content/posts/a.md": "---\ntitel: A\n---\n",
      "content/posts/b.md": "---\ntitle: 1\n---\n",
    });

    const { lines, logger } = recorder();

    await expect(run(["build"], { logger, root })).resolves.toBe(1);
    expect(lines.join("\n")).toContain(
      "[tomekit] 2 content files have errors:"
    );
  });

  it("reads the config from --config", async () => {
    const { root } = await setup({
      "content/posts/hello.md": HELLO,
      "settings/tomekit.config.ts": config,
      "tomekit.config.ts": "throw new Error('read the wrong config');\n",
    });

    const { logger } = recorder();

    await expect(
      run(["build", "--config", "settings/tomekit.config.ts"], {
        logger,
        root,
      })
    ).resolves.toBe(0);
  });

  it("reruns every transform with --force, then reuses its results", async () => {
    const { root } = await setupCounting();
    const { logger } = recorder();

    await run(["build"], { logger, root });
    await run(["build"], { logger, root });

    await expect(builtCode(root)).resolves.toContain('"run 1"');

    await expect(run(["build", "--force"], { logger, root })).resolves.toBe(0);

    await expect(builtCode(root)).resolves.toContain('"run 2"');

    await run(["build"], { logger, root });

    expect(globalThis.tomekitTransforms).toBe(2);
    await expect(builtCode(root)).resolves.toContain('"run 2"');
  });

  it("shows the usage for an unknown command", async () => {
    const { lines, logger } = recorder();

    await expect(run(["serve"], { logger, root: "/" })).resolves.toBe(1);
    expect(lines.join("\n")).toContain('Unknown command "serve".');
    expect(lines.join("\n")).toContain("Usage: tomekit <command>");
  });
});

// Tests that change a file write it more than once: on macOS, a write made while a watcher starts or stops is never reported.
async function startWatch(root: string, args: readonly string[] = []) {
  const { logger } = recorder();
  const controller = new AbortController();
  onTestFinished(() => {
    controller.abort();
  });

  return await run(["watch", ...args], {
    logger,
    root,
    signal: controller.signal,
  });
}

describe("tomekit watch", () => {
  it("rebuilds after a change made while its first build runs", async () => {
    onTestFinished(() => {
      globalThis.tomekitGate = undefined;
      globalThis.tomekitStarted = undefined;
    });

    let open: (() => void) | undefined;

    // oxlint-disable-next-line promise/avoid-new -- `Promise.withResolvers` needs lib ES2024, and the package targets ES2023.
    globalThis.tomekitGate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const project = await setup({
      "data/slug.json": '"one"',
      "tomekit.config.ts": gatedConfig,
    });

    const started = startWatch(project.root);

    await expect.poll(() => globalThis.tomekitStarted).toBe(true);

    await project.write({ "data/slug.json": '"two"' });
    await sleep(100);
    await project.write({ "data/slug.json": '"two"' });
    await sleep(100);
    await project.write({ "data/slug.json": '"two"' });

    open?.();
    await started;

    await expect
      .poll(async () => {
        const content = await importModule(project.root);

        return content.slugs();
      })
      .toStrictEqual(["two"]);
  });

  it("builds a content folder created after it started, with the config in a subfolder whose watcher cannot see it", async () => {
    const project = await setup({ "settings/tomekit.config.ts": config });

    await startWatch(project.root, ["--config", "settings/tomekit.config.ts"]);

    await expect
      .poll(async () => {
        await project.write({ "content/posts/hello.md": HELLO });
        const content = await importModule(project.root);

        return content.slugs();
      })
      .toStrictEqual(["hello"]);
  });

  it("reruns every transform with --force", async () => {
    const { root } = await setupCounting();
    const first = new AbortController();

    await run(["watch"], {
      logger: recorder().logger,
      root,
      signal: first.signal,
    });
    first.abort();
    await startWatch(root, ["--force"]);

    await expect(builtCode(root)).resolves.toContain('"run 2"');
  });

  it("rebuilds the module after a file changes", async () => {
    const project = await setup({ "content/posts/hello.md": HELLO });
    const { logger } = recorder();
    const controller = new AbortController();
    onTestFinished(() => {
      controller.abort();
    });

    await expect(
      run(["watch"], {
        logger,
        root: project.root,
        signal: controller.signal,
      })
    ).resolves.toBe(0);

    await expect
      .poll(async () => {
        await project.write({
          "content/posts/later.md": "---\ntitle: Later\n---\n",
        });
        const content = await importModule(project.root);

        return content.slugs();
      })
      .toStrictEqual(["hello", "later"]);
  });

  it(
    "rebuilds after a file a transform read is created, deleted and restored",
    { timeout: 30_000 },
    async () => {
      const project = await setup({
        "content/posts/hello.md": HELLO,
        "tomekit.config.ts": reading,
      });

      const snippet = path.join(project.root, "snippets/deep/hello.ts");
      const { logger } = recorder();
      const controller = new AbortController();
      onTestFinished(() => {
        controller.abort();
      });

      async function built() {
        return await readFile(
          path.join(project.root, ".tomekit", "content.js"),
          "utf-8"
        );
      }

      // macOS starts a watcher asynchronously, so a write right after a rebuild's `watch` can go unseen.
      async function settled(text: string) {
        await expect.poll(built, { timeout: 5000 }).toContain(text);

        await sleep(300);
      }

      await run(["watch"], {
        logger,
        root: project.root,
        signal: controller.signal,
      });
      await settled('"none"');

      await project.write({ "snippets/deep/hello.ts": "one" });
      await settled('"one"');

      await rm(snippet);
      await settled('"none"');

      await project.write({ "snippets/deep/hello.ts": "two" });
      await settled('"two"');
    }
  );
});
