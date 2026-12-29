import { watch } from "node:fs";
import type { FSWatcher } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { run } from "../src/cli";
import type { CliLogger } from "../src/cli";
import { isObject } from "../src/kind";
import { createProject, SOURCE } from "./project";

vi.mock(import("node:fs"), { spy: true });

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

/** A pattern that names a dot file or folder, and a file it loads. Each has its own folder, since one is enough for a folder's dot names to be watched. */
const DOT_PATTERNS = [
  ["**/.notes/*.md", "a/.notes/n.md"],
  ["**/.*.md", "a/.b.md"],
  ["{.drafts,x}/*.md", ".drafts/n.md"],
  ["[.]class/*.md", ".class/n.md"],
  ["@(.old|x)/*.md", ".old/n.md"],
  ["{,x}.prefix/*.md", ".prefix/n.md"],
  ["{x,[.]nested}/*.md", ".nested/n.md"],
] as const;

const dotted = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

const schema = z.strictObject({ title: z.string() });
const custom = directory("data/a/.custom");

const collections = Object.fromEntries(
  ${JSON.stringify(DOT_PATTERNS)}.map(([files], index) => [
    "posts" + index,
    { loader: directory("content/" + index, { files }), schema },
  ])
);

export default defineConfig({
  collections: {
    ...collections,
    custom: {
      loader: {
        load: async (context) => {
          context.watch("data/**/.custom/*.md");
          return await custom.load({ ...context, watch() {} });
        },
      },
      schema,
    },
  },
});
`;

const watchingDots = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: {
      loader: {
        load: ({ watch }) => {
          watch("data/**/*.md");
          for (let index = 0; index < 5; index += 1) watch(\`data/**/.n\${index}/*.md\`);
          return { entries: [] };
        },
      },
      schema: z.object({}),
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

// Reads the file named in the frontmatter, then waits for the gate.
const gatedReading = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ reads: z.string(), title: z.string() }),
      transform: async ({ metadata }, { readFile }) => {
        const body = await readFile(metadata.reads, "utf-8");
        globalThis.tomekitStarted = true;
        await globalThis.tomekitGate;
        return { body };
      },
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

// Each run reads another folder, and a failed transform's result is never reused.
const readingAnother = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
      transform: async (_source, { readFile }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;
        await readFile(\`snippets/\${globalThis.tomekitTransforms}/a.ts\`, "utf-8");
      },
    },
  },
});
`;

const HELLO = "---\ntitle: Hello\n---\n";

async function setupCounting() {
  globalThis.tomekitTransforms = 0;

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
  return await createProject({
    "tomekit.config.ts": config,
    ...files,
  });
}

interface Posts {
  slugs: () => readonly string[];
}

function hasPosts(module: unknown): module is { posts: Posts } {
  return isObject(module) && "posts" in module;
}

// Evaluated by Node, not Vite, as a script outside the plugin would.
async function importModule(root: string) {
  const code = await builtCode(root);

  const module: unknown = await import(
    /* @vite-ignore */
    `data:text/javascript,${encodeURIComponent(code)}`
  );

  if (!hasPosts(module)) {
    throw new Error(".tomekit/content.js has no posts export");
  }

  return module.posts;
}

function readingPost(title: string, reads: string) {
  return `---\ntitle: ${title}\nreads: ${reads}\n---\n`;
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

  it("rebuilds after a file a transform read changes while a later build runs", async () => {
    onTestFinished(() => {
      globalThis.tomekitGate = undefined;
      globalThis.tomekitStarted = undefined;
    });

    const project = await setup({
      "content/posts/hello.md": readingPost("One", "snippets/hello.ts"),
      "snippets/hello.ts": "old",
      "tomekit.config.ts": gatedReading,
    });

    await startWatch(project.root);
    await sleep(300);

    let open: (() => void) | undefined;

    // oxlint-disable-next-line promise/avoid-new -- `Promise.withResolvers` needs lib ES2024, and the package targets ES2023.
    globalThis.tomekitGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    globalThis.tomekitStarted = false;

    await project.write({
      "content/posts/hello.md": readingPost("Two", "snippets/hello.ts"),
    });

    await expect.poll(() => globalThis.tomekitStarted).toBe(true);

    await project.write({ "snippets/hello.ts": "new" });
    await sleep(100);
    await project.write({ "snippets/hello.ts": "new" });
    await sleep(100);

    open?.();

    await expect
      .poll(async () => await builtCode(project.root))
      .toContain('"new"');
  });

  it("opens no watcher when it rebuilds after an edit or a delete, however many files transforms read", async () => {
    const project = await setup({
      "content/posts/a/index.md": readingPost("A", "content/posts/a/code.ts"),
      "content/posts/a/code.ts": "",
      "content/posts/b/index.md": readingPost("B", "content/posts/b/code.ts"),
      "content/posts/b/code.ts": "",
      "content/posts/c/index.md": readingPost("C", "snippets/c.ts"),
      "snippets/c.ts": "",
      "tomekit.config.ts": gatedReading,
    });

    await startWatch(project.root);
    await sleep(300);
    vi.mocked(watch).mockClear();

    await project.write({
      "content/posts/a/index.md": readingPost(
        "Edited",
        "content/posts/a/code.ts"
      ),
    });

    await expect
      .poll(async () => await builtCode(project.root))
      .toContain('"Edited"');

    await rm(path.join(project.root, "content/posts/b"), { recursive: true });

    await expect
      .poll(async () => await builtCode(project.root))
      .not.toContain('"B"');

    await sleep(300);

    expect(watch).not.toHaveBeenCalled();
  });

  it("stops rebuilding when a transform fails and reads another folder on every run", async () => {
    globalThis.tomekitTransforms = 0;

    const project = await setup({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": readingAnother,
    });

    await startWatch(project.root);
    await sleep(300);
    await project.write({ "content/posts/hello.md": HELLO });
    await sleep(1500);

    const runs = globalThis.tomekitTransforms;

    expect(runs).toBeGreaterThan(1);

    await sleep(500);

    expect(globalThis.tomekitTransforms).toBe(runs);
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

    await expect(startWatch(project.root)).resolves.toBe(0);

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

  it("rebuilds after an edit to a dot file or folder that a pattern names", async () => {
    const files = [
      ...DOT_PATTERNS.map(([, file], index) => `content/${index}/${file}`),
      "data/a/.custom/n.md",
    ];

    const project = await setup({
      ...Object.fromEntries(files.map((file) => [file, HELLO])),
      "tomekit.config.ts": dotted,
    });

    await startWatch(project.root);
    // Events from creating the project can still arrive, and rebuild.
    await sleep(300);

    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop -- One at a time, so no other edit causes the rebuild.
      await expect
        .poll(async () => {
          await project.write({ [file]: `---\ntitle: Edited ${file}\n---\n` });

          return await builtCode(project.root);
        })
        .toContain(`"Edited ${file}"`);
    }
  });

  it("opens a folder's watcher at most twice, however many patterns name a dot folder in it", async () => {
    const project = await setup({
      "data/a.md": "",
      "tomekit.config.ts": watchingDots,
    });

    vi.mocked(watch).mockClear();
    await startWatch(project.root);

    const folder = path.join(project.root, "data");

    // On Linux, Node calls `watch` itself for each folder, without `recursive`.
    const opened = vi
      .mocked<(folder: string, options: { recursive?: boolean }) => FSWatcher>(
        watch
      )
      .mock.calls.filter(
        ([file, options]) => file === folder && options.recursive === true
      );

    expect(opened).toHaveLength(2);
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

      // macOS starts a watcher asynchronously, so a write right after a rebuild's `watch` can go unseen.
      async function settled(text: string) {
        await expect
          .poll(async () => await builtCode(project.root))
          .toContain(text);

        await sleep(300);
      }

      await startWatch(project.root);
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
