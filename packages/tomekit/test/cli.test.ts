import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";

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

const HELLO = "---\ntitle: Hello\n---\n";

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

  it("shows the usage for an unknown command", async () => {
    const { lines, logger } = recorder();

    await expect(run(["serve"], { logger, root: "/" })).resolves.toBe(1);
    expect(lines.join("\n")).toContain('Unknown command "serve".');
    expect(lines.join("\n")).toContain("Usage: tomekit <command>");
  });
});

describe("tomekit watch", () => {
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

    await project.write({
      "content/posts/later.md": "---\ntitle: Later\n---\n",
    });

    await expect
      .poll(async () => {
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
        await wait(300);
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
