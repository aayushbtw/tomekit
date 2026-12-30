import { randomUUID } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import {
  build,
  createLogger,
  createServer,
  createServerHotChannel,
  createServerModuleRunner,
  DevEnvironment,
  isRunnableDevEnvironment,
} from "vite";
import type {
  BuildOptions,
  HotPayload,
  Plugin,
  ServerOptions,
  UserConfig,
  ViteDevServer,
} from "vite";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { createVitest } from "vite-plus/test/node";

import { isObject } from "../src/kind";
import { tomekit } from "../src/vite";
import { createProject, png, SOURCE } from "./project";

// Counts transform runs on `globalThis`, which the config shares with the test
// even though Vite imports it separately.
const config = `
import { z } from "zod";
import { defineCollection, defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: defineCollection({
      loader: directory("content/posts"),
      schema: z.object({ date: z.coerce.date(), title: z.string() }),
      transform: (source, { dev }) => {
        globalThis.tomekitRuns = (globalThis.tomekitRuns ?? 0) + 1;
        globalThis.tomekitDev = dev;
        return {
          metadata: { date: source.metadata.date, title: source.metadata.title },
        };
      },
    }),
  },
});
`;

// A collection read from a JSON file outside any content folder, the way a loader written in the config would.
const loaderConfig = `
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    pages: {
      loader: {
        load: async ({ root, watch }) => {
          watch("data/*.json");
          return {
            entries: JSON.parse(await readFile(path.join(root, "data/pages.json"), "utf-8")),
          };
        },
      },
      schema: z.object({ title: z.string() }),
    },
  },
});
`;

// Each post's body is a module next to it, the way an MDX file is with `@mdx-js/rollup`.
const moduleConfig = `
import { z } from "zod";
import { defineConfig, directory, fileModule } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: ({ file }) => {
        globalThis.tomekitRuns = (globalThis.tomekitRuns ?? 0) + 1;
        return { body: fileModule(file.path.replace(/\\.md$/u, ".js")) };
      },
    },
  },
});
`;

// Two collections, each with its own image, so a bundle that imports one can drop the other's.
const imageConfig = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

const collection = (folder) => ({
  loader: directory(folder, { files: "*.md" }),
  schema: z.object({ cover: z.string() }),
  transform: async ({ metadata }, { image }) => ({ metadata: { cover: await image(metadata.cover) } }),
});

export default defineConfig({
  collections: { notes: collection("content/notes"), posts: collection("content/posts") },
});
`;

const IMAGE_FILES = {
  "content/notes/a.md": "---\ncover: ./note.png\n---\n",
  "content/notes/note.png": png(10, 10),
  "content/posts/hello.md": "---\ncover: ./post.png\n---\n",
  "content/posts/post.png": png(20, 20),
  "tomekit.config.ts": imageConfig,
};

const kindsConfig = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

const collection = (folder, transform) => ({
  loader: directory(folder),
  schema: z.object({ date: z.coerce.date(), title: z.string() }),
  transform,
});

export default defineConfig({
  collections: {
    links: collection("content/posts", ({ metadata }) => ({
      metadata: { ...metadata, url: new URL("https://example.com") },
    })),
    Posts: collection("content/notes"),
    posts: collection("content/posts"),
  },
});
`;

interface BuildOnceOptions extends Pick<
  BuildOptions,
  "assetsInlineLimit" | "ssr"
> {
  input: string;
  plugins: Plugin[];
  root: string;
}

async function buildOnce({
  input,
  plugins,
  root,
  ...options
}: BuildOnceOptions) {
  const result = await build({
    build: { ...options, rolldownOptions: { input }, write: false },
    configFile: false,
    logLevel: "silent",
    plugins,
    root,
  });

  const output = [result]
    .flat()
    .flatMap((bundle) => ("output" in bundle ? bundle.output : []));

  const chunks = output.filter((file) => file.type === "chunk");

  return {
    assets: output.flatMap((file) =>
      file.type === "asset" ? [file.fileName] : []
    ),
    chunks,
    code: chunks.map((chunk) => chunk.code).join("\n"),
  };
}

/** A build with assets as files, never inlined, so each image keeps its URL. */
async function bundleImages(root: string, input: string, ssr: boolean) {
  return await buildOnce({
    assetsInlineLimit: 0,
    input,
    plugins: [tomekit()],
    root,
    ssr,
  });
}

function pages(...metadata: object[]) {
  return JSON.stringify(
    metadata.map((entry, index) => ({ metadata: entry, slug: String(index) }))
  );
}

interface Post {
  body: string;
  metadata: { date: Date; title: string };
}

interface Posts {
  documents: () => readonly Post[];
  get: (slug: string) => Post | undefined;
}

interface Collections {
  get: (name: string) => Posts | undefined;
  names: () => readonly string[];
}

declare global {
  var tomekitDev: boolean | undefined;
  var tomekitRuns: number | undefined;
}

type LoadedModule = Awaited<ReturnType<ViteDevServer["ssrLoadModule"]>>;

function hasCollections(
  module: LoadedModule
): module is LoadedModule & { collections: Collections } {
  return "collections" in module;
}

// Through a file that imports it, the way an app would, not by loading the id directly.
async function loadCollections(dev: ViteDevServer) {
  const module = await dev.ssrLoadModule("/src/read.ts");

  if (!hasCollections(module)) {
    throw new Error("tomekit/content has no collections export");
  }

  return module.collections;
}

function documentsOf({ get, names }: Collections) {
  return Object.fromEntries(
    names().map((name) => [name, get(name)?.documents()])
  );
}

async function importWritten(root: string) {
  const file = pathToFileURL(path.join(root, ".tomekit", "content.js"));
  file.searchParams.set("t", String(performance.now()));

  const module: unknown = await import(
    /* @vite-ignore */
    file.href
  );

  if (!isObject(module) || !hasCollections(module)) {
    throw new Error(".tomekit/content.js has no collections export");
  }

  return module.collections;
}

/** What a page shows when the module runner evaluates its modules again, while Vite still caches their code. */
async function reloadedTitle(dev: ViteDevServer) {
  const { ssr } = dev.environments;

  if (!isRunnableDevEnvironment(ssr)) {
    throw new TypeError("the ssr environment can't run modules");
  }

  ssr.runner.clearCache();
  const module: LoadedModule = await ssr.runner.import("/src/read.ts");

  return hasCollections(module)
    ? module.collections.get("posts")?.get("hello")?.metadata.title
    : undefined;
}

async function loadPosts(dev: ViteDevServer) {
  const collections = await loadCollections(dev);
  const posts = collections.get("posts");

  if (posts === undefined) {
    throw new Error("tomekit/content has no posts collection");
  }

  return posts;
}

/** A browser's HMR connection to a listening dev server. */
function connect(dev: ViteDevServer) {
  const [local] = dev.resolvedUrls?.local ?? [];

  if (local === undefined) {
    throw new Error("dev server is not listening");
  }

  const url = new URL(local);
  url.protocol = "ws:";

  const socket = new WebSocket(url, "vite-hmr");
  const received: string[] = [];
  socket.addEventListener("message", (event) => {
    received.push(String(event.data));
  });

  return { received, socket };
}

// Tests that change a file write it again until they see the result: on macOS, a write made while a watcher starts or stops is never reported.
async function start(
  files: Record<string, string | Uint8Array>,
  options?: ServerOptions
) {
  onTestFinished(() => {
    globalThis.tomekitDev = undefined;
    globalThis.tomekitRuns = 0;
  });

  const project = await createProject({
    "src/read.ts": 'export { collections } from "tomekit/content";\n',
    "tomekit.config.ts": config,
    ...files,
  });

  const messages: string[] = [];
  const logger = createLogger("silent");
  logger.error = (message) => {
    messages.push(message);
  };

  logger.warn = (message) => {
    messages.push(message);
  };

  const server = await createServer({
    configFile: false,
    customLogger: logger,
    plugins: [tomekit()],
    root: project.root,
    // No Vite watcher: on macOS each folder it adds restarts the FSEvents stream that tomekit's watcher shares, dropping writes made meanwhile.
    server: options ?? { hmr: false, middlewareMode: true, watch: null },
  });

  onTestFinished(async () => {
    await server.close();
  });

  return { messages, project, server };
}

async function serve(options: UserConfig) {
  const server = await createServer({
    configFile: false,
    logLevel: "silent",
    server: { hmr: false, middlewareMode: true, watch: null },
    ...options,
  });

  onTestFinished(async () => {
    await server.close();
  });

  return server;
}

/** The file watchers that keep this process from exiting. */
function openWatchers() {
  return process
    .getActiveResourcesInfo()
    .filter((name) => name === "FSEventWrap");
}

const temporaryFolders = `
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: {
        load: async ({ root, watch }) => {
          globalThis.tomekitRuns = (globalThis.tomekitRuns ?? 0) + 1;
          const folder = \`temporary/\${globalThis.tomekitRuns}\`;
          await mkdir(path.join(root, folder), { recursive: true });
          watch("content/**/*.md");
          watch(\`\${folder}/**\`);
          return { entries: [] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

const HELLO = "---\ntitle: Hello\ndate: 2026-03-27\n---\n";

const LATER = "---\ntitle: Later\ndate: 2026-04-01\n---\n";

describe("tomekit()", () => {
  it("serves every collection in file path order", async () => {
    const { server: dev } = await start({
      "content/posts/hello.md": HELLO,
      "content/posts/later.md": LATER,
    });

    const posts = await loadPosts(dev);

    expect(posts.documents().map((post) => post.metadata.title)).toStrictEqual([
      "Hello",
      "Later",
    ]);
    expect(posts.get("hello")?.metadata.date).toBeInstanceOf(Date);
    expect(globalThis.tomekitDev).toBe(true);
  });

  it("serves the same documents in dev as a build does", async () => {
    const { project, server: dev } = await start({
      "content/notes/hello.md": LATER,
      "content/posts/hello.md": `${HELLO}\n— 'quoted' "text" \\n \${x} \u2028 👋 </script>\n`,
      "content/posts/later.md": LATER,
      "tomekit.config.ts": kindsConfig,
    });

    const served = documentsOf(await loadCollections(dev));

    await build({
      build: { outDir: "out", ssr: "src/read.ts" },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
    });

    const built = documentsOf(await importWritten(project.root));

    expect(served).toStrictEqual(built);
    expect(served.Posts?.map((post) => post.metadata.title)).toStrictEqual([
      "Later",
    ]);
  });

  it("serves a collection the config adds and drops one it removes", async () => {
    const { project, server: dev } = await start({
      "content/notes/note.md": HELLO,
      "content/posts/hello.md": HELLO,
    });

    async function titlesAfter(edited: string) {
      await project.write({ "tomekit.config.ts": edited });
      const documents = documentsOf(await loadCollections(dev));

      return Object.entries(documents).map(([name, posts]) => [
        name,
        posts?.map((post) => post.metadata.title),
      ]);
    }

    const notes = config
      .replace("posts:", "notes:")
      .replace("content/posts", "content/notes");

    await loadPosts(dev);

    await expect
      .poll(async () => await titlesAfter(kindsConfig))
      .toStrictEqual([
        ["links", ["Hello"]],
        ["Posts", ["Hello"]],
        ["posts", ["Hello"]],
      ]);
    await expect
      .poll(async () => await titlesAfter(notes))
      .toStrictEqual([["notes", ["Hello"]]]);
  });

  it("writes the documents it serves after an edit to .tomekit/content.js", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    await loadPosts(dev);

    for (const [source, title] of [
      [LATER, "Later"],
      [HELLO, "Hello"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- One edit after the other.
      await expect
        .poll(async () => {
          await project.write({ "content/posts/hello.md": source });
          const posts = await loadPosts(dev);

          return posts.get("hello")?.metadata.title;
        })
        .toBe(title);

      // oxlint-disable-next-line no-await-in-loop -- Before the next edit.
      const written = await importWritten(project.root);

      expect(written.get("posts")?.get("hello")?.metadata.title).toBe(title);
    }
  });

  it("serves a changed body, changed metadata, and a post that was deleted and added again", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": `${HELLO}One\n`,
      "content/posts/later.md": `${LATER}Kept\n`,
    });

    const hello = path.join(project.root, "content/posts/hello.md");
    const kept = { body: "Kept\n", title: "Later" };

    await loadPosts(dev);

    for (const [source, expected] of [
      [`${HELLO}Two\n`, { body: "Two\n", title: "Hello" }],
      [`${LATER}Two\n`, { body: "Two\n", title: "Later" }],
      [undefined, undefined],
      [`${HELLO}One\n`, { body: "One\n", title: "Hello" }],
    ] as const) {
      const all = expected === undefined ? [kept] : [expected, kept];

      // oxlint-disable-next-line no-await-in-loop -- One edit after the other.
      await expect
        .poll(async () => {
          await (source === undefined
            ? rm(hello, { force: true })
            : project.write({ "content/posts/hello.md": source }));
          const posts = await loadPosts(dev);

          return posts
            .documents()
            .map(({ body, metadata }) => ({ body, title: metadata.title }));
        })
        .toStrictEqual(all);

      // oxlint-disable-next-line no-await-in-loop -- Before the next edit.
      const [served, written] = await Promise.all([
        loadPosts(dev),
        importWritten(project.root),
      ]);

      expect(written.get("posts")?.documents()).toStrictEqual(
        served.documents()
      );
    }
  });

  it.each<[string, (post: Post) => object | string]>([
    ["read twice", (post) => [post.body, post.body]],
    ["spread", (post) => ({ ...post })],
    ["destructured", ({ body, ...rest }) => [body, rest]],
    ["written as JSON", (post) => JSON.stringify(post)],
    ["cloned", (post) => structuredClone(post)],
    ["listed", (post) => Object.entries(post)],
    ["frozen", (post) => Object.freeze(post).body],
    ["assigned", (post) => Object.assign(post, { body: "New" })],
    [
      "assigned after sealing",
      (post) => Object.assign(Object.seal(post), { body: "New" }),
    ],
    ["compared", (post) => post],
  ])(
    "gives documents in dev that act like plain objects when %s",
    async (_, use) => {
      const { project, server: dev } = await start({
        "content/posts/hello.md": `${HELLO}— 'Body' 👋\n`,
      });

      const posts = await loadPosts(dev);
      const [served] = posts.documents();
      const written = await importWritten(project.root);
      const [plain] = written.get("posts")?.documents() ?? [];

      if (served === undefined || plain === undefined) {
        throw new Error("no documents");
      }

      expect(use(served)).toStrictEqual(use(plain));
      expect(served).toStrictEqual(plain);
    }
  );

  it("serves a body with half of a surrogate pair, which UTF-8 can't hold", async () => {
    const { server: dev } = await start({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": config.replace(
        "return {",
        'return { body: "\\uD83D|",'
      ),
    });

    const posts = await loadPosts(dev);

    expect(posts.get("hello")?.body).toBe("\uD83D|");
  });

  it("still gives a page the bodies it hasn't read when .tomekit is deleted", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": `${HELLO}Body\n`,
    });

    const posts = await loadPosts(dev);
    await rm(path.join(project.root, ".tomekit"), { recursive: true });

    expect(posts.get("hello")?.body).toBe("Body\n");
  });

  it("keeps no file open for each reload", async () => {
    const { server: dev } = await start({ "content/posts/hello.md": HELLO });

    await reloadedTitle(dev);
    const before = await readdir("/dev/fd");

    for (let round = 0; round < 20; round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- One reload after the other.
      await reloadedTitle(dev);
    }

    const after = await readdir("/dev/fd");

    expect(after.length).toBeLessThan(before.length + 5);
  });

  it.each([
    ["in the Vite root", "."],
    ["outside the Vite root", "app"],
  ])(
    "keeps serving documents after .tomekit %s is deleted",
    async (_, viteRoot) => {
      const { root } = await createProject({
        // From an earlier run, since Vite's watcher treats a missing folder differently.
        ".tomekit/content.js": "",
        "content/posts/hello.md": HELLO,
        "tomekit.config.ts": config,
        [path.join(viteRoot, "src/read.ts")]:
          'export { collections } from "tomekit/content";\n',
      });

      const dev = await serve({
        plugins: [tomekit({ root: path.relative(viteRoot, ".") })],
        root: path.join(root, viteRoot),
        server: { hmr: false, middlewareMode: true },
      });

      const output = path.join(root, ".tomekit");

      await expect(reloadedTitle(dev)).resolves.toBe("Hello");

      // Twice, since a watcher can lose a folder that was deleted once.
      for (const _round of [1, 2]) {
        // Vite reports a deleted file only once its watcher has seen it.
        // oxlint-disable-next-line no-await-in-loop -- One deletion after the other.
        await expect
          .poll(() =>
            Object.entries(dev.watcher.getWatched()).flatMap(
              ([folder, files]) =>
                path.dirname(folder) === path.join(output, "dev") ? files : []
            )
          )
          .toHaveLength(1);

        // oxlint-disable-next-line no-await-in-loop -- One deletion after the other.
        await rm(output, { recursive: true });

        // oxlint-disable-next-line no-await-in-loop -- Before the next deletion.
        await expect
          .poll(async () => await reloadedTitle(dev).catch(() => null))
          .toBe("Hello");
      }
    }
  );

  it("keeps the documents of two plugins on one root apart, even from two copies of tomekit", async () => {
    const { root } = await createProject({
      "content/notes/hello.md": LATER,
      "content/posts/hello.md": HELLO,
      "notes.config.ts": config.replace("content/posts", "content/notes"),
      "src/read.ts": 'export { collections } from "tomekit/content";\n',
      "tomekit.config.ts": config,
    });

    vi.resetModules();
    // As in a worker thread, which loads its own copy in the same process.
    const first = await import("../src/vite");
    vi.resetModules();
    const second = await import("../src/vite");

    const posts = await serve({ plugins: [first.tomekit()], root });

    const notes = await serve({
      plugins: [second.tomekit({ config: "notes.config.ts" })],
      root,
    });

    await expect(reloadedTitle(posts)).resolves.toBe("Hello");
    await expect(reloadedTitle(notes)).resolves.toBe("Later");
    await expect(reloadedTitle(posts)).resolves.toBe("Hello");
  });

  it("doesn't write the documents again when another write's temporary file goes away", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    await loadPosts(dev);

    const directory = path.join(project.root, ".tomekit", "dev");

    const [file] = await readdir(directory, { recursive: true }).then((names) =>
      names.filter((name) => name.endsWith(".json"))
    );

    const documents = path.join(directory, String(file));
    const before = await stat(documents);

    dev.watcher.emit("unlink", `${documents}.${randomUUID()}.tmp`);
    await loadPosts(dev);

    const after = await stat(documents);

    expect(after.ino).toBe(before.ino);
  });

  it("gives server code a module without imports, so a test that mocks node:fs still gets documents", async () => {
    const { server: dev } = await start({ "content/posts/hello.md": HELLO });

    const result =
      await dev.environments.ssr.transformRequest("tomekit/content");

    expect(result?.deps).toStrictEqual([]);
  });

  it.each<[string, string, UserConfig]>([
    [
      "an environment that runs outside Node",
      "worker",
      {
        environments: {
          worker: {
            consumer: "server",
            dev: {
              createEnvironment: (name, resolved) =>
                new DevEnvironment(name, resolved, {
                  hot: false,
                  transport: createServerHotChannel(),
                }),
            },
          },
        },
      },
    ],
    [
      "SSR that targets a web worker, as @cloudflare/vitest-pool-workers sets",
      "ssr",
      { ssr: { target: "webworker" } },
    ],
  ])("gives %s a module that reads no files", async (_, name, options) => {
    const { root } = await createProject({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": config,
    });

    const dev = await serve({ ...options, plugins: [tomekit()], root });
    const environment = dev.environments[name];

    if (environment === undefined) {
      throw new Error(`no ${name} environment`);
    }

    await environment.transformRequest("tomekit/content");
    await rm(path.join(root, ".tomekit"), { recursive: true });

    const runner = createServerModuleRunner(environment, { hmr: false });
    const module: LoadedModule = await runner.import("tomekit/content");

    if (!hasCollections(module)) {
      throw new Error("tomekit/content has no collections export");
    }

    expect(
      module.collections.get("posts")?.get("hello")?.metadata.date
    ).toStrictEqual(new Date("2026-03-27"));
  });

  it("serves tomekit/content in dev SSR when tomekit is installed in node_modules", async () => {
    // As npm installs it: a real folder in node_modules, which Vite's dev SSR externalizes unless told not to.
    const { server: dev } = await start({
      "content/posts/hello.md": HELLO,
      "node_modules/tomekit/content.mjs":
        'throw new Error("the stub loaded instead of the plugin\'s module");\n',
      "node_modules/tomekit/package.json": JSON.stringify({
        exports: { "./content": "./content.mjs" },
        name: "tomekit",
        type: "module",
      }),
      // Without its own package.json, the project sits inside tomekit's, and `tomekit/content` resolves to it by name.
      "package.json": JSON.stringify({ name: "app", type: "module" }),
    });

    const posts = await loadPosts(dev);

    expect(posts.get("hello")?.metadata.title).toBe("Hello");
  });

  it("serves an image's src in dev as its path from the root", async () => {
    const { server: dev } = await start(IMAGE_FILES);

    const collections = await loadCollections(dev);

    expect(collections.get("posts")?.get("hello")?.metadata).toStrictEqual({
      cover: {
        format: "png",
        height: 20,
        src: "/content/posts/post.png",
        width: 20,
      },
    });
  });

  it("stops rebuilding when a loader makes and watches another folder on every load", async () => {
    const { project, server: dev } = await start({
      "content/hello.md": HELLO,
      "tomekit.config.ts": temporaryFolders,
    });

    await loadCollections(dev);
    await sleep(300);
    await project.write({ "content/hello.md": LATER });
    await sleep(1500);

    const runs = globalThis.tomekitRuns;

    expect(runs).toBeGreaterThan(1);

    // As a page that reloads does.
    await loadCollections(dev);
    await sleep(500);

    expect(globalThis.tomekitRuns).toBe(runs);
  });

  it("reloads for a new file and reruns only what changed", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    await loadPosts(dev);

    expect(globalThis.tomekitRuns).toBe(1);

    await expect
      .poll(async () => {
        await project.write({ "content/posts/later.md": LATER });
        const posts = await loadPosts(dev);

        return posts.get("later")?.metadata.title;
      })
      .toBe("Later");
    expect(globalThis.tomekitRuns).toBe(2);
  });

  it("watches a folder the config adds after a restart that reuses the plugin", async () => {
    const { project, server: dev } = await start({
      "content/notes/note.md": HELLO,
      "content/posts/hello.md": HELLO,
    });

    await dev.restart();
    await loadPosts(dev);
    await sleep(300);

    // Written once: a rebuild for a second write could pick up the edit below, watched or not.
    await project.write({
      "tomekit.config.ts": config.replace("content/posts", "content/notes"),
    });

    await expect
      .poll(async () => {
        const posts = await loadPosts(dev);

        return posts.get("note")?.metadata.title;
      })
      .toBe("Hello");

    await sleep(300);

    await expect
      .poll(async () => {
        await project.write({ "content/notes/note.md": LATER });
        const posts = await loadPosts(dev);

        return posts.get("note")?.metadata.title;
      })
      .toBe("Later");
  });

  it("leaves no file watcher open once it closes after restarts that reuse the plugin", async () => {
    const before = openWatchers();

    const { server: dev } = await start({ "content/posts/hello.md": HELLO });

    await loadPosts(dev);

    expect(openWatchers().length).toBeGreaterThan(before.length);

    await dev.restart();
    await dev.restart();
    await dev.close();

    expect(openWatchers()).toStrictEqual(before);
  });

  it("reloads each of two servers that share the plugin, as Nuxt's client and SSR servers do", async () => {
    const { project, server: client } = await start({
      "content/posts/hello.md": HELLO,
    });

    const ssr = await createServer({
      configFile: false,
      logLevel: "silent",
      plugins: client.config.plugins.filter(({ name }) => name === "tomekit"),
      root: project.root,
      server: { hmr: false, middlewareMode: true, watch: null },
    });

    onTestFinished(async () => {
      await ssr.close();
    });

    const reloaded = new Set<ViteDevServer>();

    for (const dev of [client, ssr]) {
      dev.environments.client.hot.send = () => {
        reloaded.add(dev);
      };

      // oxlint-disable-next-line no-await-in-loop -- In the order they started.
      await loadPosts(dev);
    }

    let edits = 0;

    await expect
      .poll(async () => {
        edits += 1;

        await project.write({
          "content/posts/hello.md": `---\ntitle: Edit ${edits}\n---\n`,
        });

        return reloaded.size;
      })
      .toBe(2);
  });

  it("leaves an edit that keeps the module the same to the bundler, without a full reload", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.js": 'export default "Hello";\n',
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": moduleConfig,
    });

    const reloads: string[] = [];
    const { hot } = dev.environments.ssr;
    const send = hot.send.bind(hot);

    // Passed on: the module runner that loads SSR modules talks over this channel too.
    hot.send = (payload: HotPayload) => {
      if (payload.type === "full-reload") {
        reloads.push(payload.type);
      }

      send(payload);
    };

    await loadCollections(dev);

    await expect
      .poll(async () => {
        await project.write({
          "content/posts/hello.md": `${HELLO}\nMore text\n`,
        });

        return globalThis.tomekitRuns;
      })
      .toBe(2);

    // Waits for the rebuild, which decides whether to reload.
    await loadCollections(dev);

    expect(reloads).toStrictEqual([]);

    await expect
      .poll(async () => {
        await project.write({
          "content/posts/hello.md": HELLO.replace("Hello", "Hi"),
        });

        return reloads;
      })
      .toStrictEqual(["full-reload"]);
  });

  it.each([
    ["a new file", { "content/posts/later.md": LATER }],
    ["only a body", { "content/posts/hello.md": `${HELLO}Body\n` }],
  ])(
    "reloads the browser when %s changes, even though only server code imports it",
    async (_, edited) => {
      const { project, server: dev } = await start({
        "content/posts/hello.md": HELLO,
      });

      const sent: HotPayload[] = [];
      dev.environments.client.hot.send = (payload: HotPayload) => {
        sent.push(payload);
      };

      await loadPosts(dev);

      await expect
        .poll(async () => {
          await project.write(edited);

          return sent.some(({ type }) => type === "full-reload");
        })
        .toBeTruthy();

      // Lets the rebuild finish before the project is deleted.
      await loadPosts(dev);
    }
  );

  it("keeps serving the other files when one is broken", async () => {
    const { messages, server: dev } = await start({
      "content/posts/broken.md": "---\ntitle: Broken\n---\n",
      "content/posts/hello.md": HELLO,
    });

    const posts = await loadPosts(dev);

    expect(posts.documents().map((post) => post.metadata.title)).toStrictEqual([
      "Hello",
    ]);
    expect(messages.join("\n")).toContain("content/posts/broken.md:2:1: date:");
  });

  it("shows broken files in the error overlay", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    const sent: HotPayload[] = [];
    dev.environments.client.hot.send = (payload: HotPayload) => {
      sent.push(payload);
    };

    await expect
      .poll(async () => {
        await project.write({
          "content/posts/broken.md": "---\ntitle: 1\n---\n",
        });

        return sent.some((payload) => payload.type === "error");
      })
      .toBeTruthy();

    const overlay = sent.find((payload) => payload.type === "error");

    expect(overlay?.err.plugin).toBe("tomekit");
    expect(overlay?.err.loc).toStrictEqual({
      column: 1,
      file: path.join(project.root, "content/posts/broken.md"),
      line: 2,
    });
    expect(overlay?.err.message).toContain(
      "content/posts/broken.md:2:1: date:"
    );
  });

  it("shows the overlay again to a browser that connects later", async () => {
    const { server: dev } = await start(
      {
        "content/posts/broken.md": "---\ntitle: 1\n---\n",
        "content/posts/hello.md": HELLO,
      },
      { port: 0 }
    );

    await dev.listen();

    // Vite replays a buffered error to the first browser only, so the second one tests the resend.
    const first = connect(dev);

    await expect
      .poll(() => first.received.join("\n"))
      .toContain('"type":"connected"');

    const second = connect(dev);

    await expect
      .poll(() => second.received.join("\n"))
      .toContain("content/posts/broken.md:2:1: date:");

    first.socket.close();
    second.socket.close();
  });

  it("reloads the browser once an error is fixed, even when the content is the same as before it", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    let sent: string[] = [];
    dev.environments.client.hot.send = (payload: HotPayload) => {
      sent.push(payload.type);
    };

    await loadPosts(dev);

    await expect
      .poll(async () => {
        await project.write({
          "content/posts/broken.md": "---\ntitle: 1\n---\n",
        });

        return sent;
      })
      .toContain("error");

    sent = [];
    await rm(path.join(project.root, "content/posts/broken.md"));

    await expect.poll(() => sent).toContain("full-reload");

    sent = [];
    await project.write({ "tomekit.config.ts": "export default {{\n" });

    await expect.poll(() => sent).toContain("full-reload");

    sent = [];
    await project.write({ "tomekit.config.ts": config });

    await expect.poll(() => sent).toContain("full-reload");
  });

  it("points the overlay at the config for an entry without a file", async () => {
    const { project, server: dev } = await start({
      "data/pages.json": pages({ title: "One" }),
      "tomekit.config.ts": loaderConfig,
    });

    const sent: HotPayload[] = [];
    dev.environments.client.hot.send = (payload: HotPayload) => {
      sent.push(payload);
    };

    await expect
      .poll(async () => {
        await project.write({ "data/pages.json": pages({}) });

        return sent.some((payload) => payload.type === "error");
      })
      .toBeTruthy();

    const overlay = sent.find((payload) => payload.type === "error");

    expect(overlay?.err.loc?.file).toBe(
      path.join(project.root, "tomekit.config.ts")
    );
    expect(overlay?.err.message).toContain('pages.get("0"): title:');
  });

  it("fails on collection names it cannot generate types for", async () => {
    const { server: dev } = await start({
      "tomekit.config.ts": config.replace(
        "posts: defineCollection",
        '"blog-posts": defineCollection'
      ),
    });

    await expect(loadPosts(dev)).rejects.toThrow(
      'tomekit.config.ts is invalid:\ncollection "blog-posts" has an invalid name.'
    );
  });

  it("warns when tsconfig.json does not map tomekit/content", async () => {
    const { messages } = await start({
      "content/posts/hello.md": HELLO,
      "tsconfig.json": '{ "compilerOptions": { "strict": true } }',
    });

    await expect
      .poll(() => messages.join("\n"))
      .toContain('"tomekit/content*": ["./.tomekit/content*"]');
  });

  it("warns when tomekit/content reaches the browser bundle", async () => {
    const { messages, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    await dev.environments.client.transformRequest("tomekit/content");

    expect(messages.join("\n")).toContain("imported in the browser bundle");
  });

  // Vite reads a dev module's watch files as its imports once it is reloaded, and a content folder can't be imported.
  it("serves tomekit/content to the browser bundle again after content changes", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    const { client } = dev.environments;
    await client.transformRequest("tomekit/content");

    await expect
      .poll(async () => {
        await project.write({ "content/posts/later.md": LATER });

        return globalThis.tomekitRuns;
      })
      .toBe(2);

    const result = await client.transformRequest("tomekit/content");

    expect(result?.code).toContain("Later");
  });

  it("keeps tomekit out of dependency pre-bundling in every environment", async () => {
    const { server: dev } = await start({});

    for (const environment of Object.values(dev.environments)) {
      expect(environment.config.optimizeDeps.exclude).toStrictEqual(
        expect.arrayContaining(["tomekit", "tomekit/content"])
      );
    }
  });

  it("rewrites types after a change, before anything imports the content", async () => {
    const { project } = await start({
      "content/posts/hello.md": HELLO,
    });

    await expect
      .poll(async () => {
        await project.write({ "content/posts/later.md": LATER });

        return await readFile(
          path.join(project.root, ".tomekit", "content.d.ts"),
          "utf-8"
        );
      })
      .toContain('  "posts": "hello" | "later";');
  });

  it("logs a config that fails to load as soon as the server starts", async () => {
    const { messages } = await start({
      "tomekit.config.ts": 'throw new Error("typo in config");\n',
    });

    await expect
      .poll(() => messages.join("\n"))
      .toContain("[tomekit] tomekit.config.ts failed to load: typo in config");
  });

  it("names the default export a config needs", async () => {
    const { messages } = await start({
      "tomekit.config.ts": "export const collections = {};\n",
    });

    await expect
      .poll(() => messages.join("\n"))
      .toContain(
        "tomekit.config.ts must export a config as its default export"
      );
  });
});

describe("vitest --watch", () => {
  it("reads content again after an edit and after .tomekit is deleted", async () => {
    const project = await createProject({
      "content/posts/hello.md": HELLO,
      "test/title.test.ts": `
import { posts } from "tomekit/content";
import { it } from "vitest";

it(posts.get("hello").metadata.title, () => {});
`,
      "tomekit.config.ts": config,
    });

    const runner = await createVitest(
      { config: false, reporters: [{}], root: project.root, watch: true },
      { plugins: [tomekit()] }
    );

    onTestFinished(async () => {
      await runner.close();
    });

    async function titles() {
      const { testModules } = await runner.rerunTestSpecifications(
        await runner.globTestSpecifications()
      );

      return testModules.flatMap((module) => [
        ...module.errors().map((error) => error.message),
        ...[...module.children.allTests()].map((test) => test.name),
      ]);
    }

    await runner.start();

    await expect(titles()).resolves.toStrictEqual(["Hello"]);

    await project.write({ "content/posts/hello.md": LATER });

    await expect.poll(titles).toStrictEqual(["Later"]);

    await rm(path.join(project.root, ".tomekit"), { recursive: true });

    await expect.poll(titles).toStrictEqual(["Later"]);
  });
});

describe("vite build", () => {
  it("bundles only the collections a module imports", async () => {
    const project = await createProject({
      "content/notes/a.md": "---\ndate: 2026-03-27\ntitle: NOTES_ONLY\n---\n",
      "content/posts/hello.md": HELLO,
      "src/main.ts":
        'import { posts } from "tomekit/content";\nexport default posts.slugs();\n',
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    notes: { loader: directory("content/notes"), schema: z.object({ date: z.coerce.date(), title: z.string() }) },
    posts: { loader: directory("content/posts"), schema: z.object({ title: z.string() }) },
  },
});
`,
    });

    const { code } = await buildOnce({
      input: "src/main.ts",
      plugins: [tomekit()],
      root: project.root,
      ssr: true,
    });

    expect(code).toContain("content/posts/hello.md");
    expect(code).not.toContain("NOTES_ONLY");
    expect(code).not.toContain("new Date");
  });

  it("hashes the images of only the collections a module imports", async () => {
    const project = await createProject({
      ...IMAGE_FILES,
      "src/server.ts":
        'import { posts } from "tomekit/content";\nexport default posts.get("hello").metadata.cover.src;\n',
    });

    const { code } = await bundleImages(project.root, "src/server.ts", true);

    expect(code).toMatch(/"\/assets\/post-[\w-]+\.png"/u);
    expect(code).not.toContain("note");
  });

  it("emits each image into the client build under the URL server code reads, even when only server code imports content", async () => {
    const project = await createProject({
      ...IMAGE_FILES,
      "src/main.ts": "export const answer = 42;\n",
      "src/server.ts":
        'import { collections } from "tomekit/content";\nexport default collections.names().map((name) => collections.get(name).get(name === "posts" ? "hello" : "a").metadata.cover.src);\n',
    });

    const server = await bundleImages(project.root, "src/server.ts", true);
    const client = await bundleImages(project.root, "src/main.ts", false);
    const urls = server.code.match(/\/assets\/[\w-]+\.png/gu) ?? [];

    expect(client.assets.map((asset) => `/${asset}`).toSorted()).toStrictEqual(
      urls.toSorted()
    );
    expect(urls).toHaveLength(2);
  });

  it("splits each module body into its own chunk, imported on demand", async () => {
    const project = await createProject({
      "content/posts/hello.js": 'export default "HELLO_BODY";\n',
      "content/posts/hello.md": HELLO,
      "src/main.ts": `import { posts } from "tomekit/content";
import { importModule } from "tomekit/content-modules";
export default async () => (await importModule(posts.get("hello").body)).default;
`,
      "tomekit.config.ts": moduleConfig,
    });

    const { chunks } = await buildOnce({
      input: "src/main.ts",
      plugins: [tomekit()],
      root: project.root,
      ssr: true,
    });

    const entry = chunks.find((chunk) => chunk.isEntry);
    const body = chunks.find((chunk) => chunk.code.includes("HELLO_BODY"));

    expect(body?.isEntry).toBe(false);
    expect(entry?.dynamicImports).toContain(body?.fileName);
  });

  it("splits each generated module into its own chunk, compiling text by its extension", async () => {
    const project = await createProject({
      "content/posts/hello.md": `${HELLO}VALUE_BODY\n`,
      "src/main.ts": `import { pages, posts } from "tomekit/content";
import { importModule } from "tomekit/content-modules";
export const post = async () => (await importModule(posts.get("hello").body)).default;
export const page = async () => (await importModule(pages.get("cms").body)).default;
`,
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory, textModule, valueModule } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    pages: {
      loader: { load: () => ({ entries: [{ body: "TEXT_BODY", slug: "cms" }] }) },
      schema: z.object({}),
      transform: ({ body }) => ({ body: textModule(body, "shout") }),
    },
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: ({ body }) => ({ body: valueModule(body.trim()) }),
    },
  },
});
`,
    });

    const { chunks } = await buildOnce({
      input: "src/main.ts",
      plugins: [
        tomekit(),
        {
          name: "shout",
          transform: (code, id) =>
            id.endsWith(".shout")
              ? `export default ${JSON.stringify(code.toLowerCase())};`
              : undefined,
        },
      ],
      root: project.root,
      ssr: true,
    });

    const entry = chunks.find((chunk) => chunk.isEntry);
    const value = chunks.find((chunk) => chunk.code.includes("VALUE_BODY"));
    const text = chunks.find((chunk) => chunk.code.includes("text_body"));

    expect(entry?.code).not.toMatch(/VALUE_BODY|text_body/iu);
    expect(entry?.dynamicImports).toStrictEqual(
      expect.arrayContaining([value?.fileName, text?.fileName])
    );
  });

  it("reads the config and content from root and writes .tomekit there, when Vite's root is a subfolder", async () => {
    const project = await createProject({
      "app/src/main.ts":
        'import { posts } from "tomekit/content";\nexport default posts.slugs();\n',
      "content/posts/hello.md": HELLO,
      "tomekit.blog.ts": config,
    });

    const { code } = await buildOnce({
      input: "src/main.ts",
      plugins: [tomekit({ config: "tomekit.blog.ts", root: ".." })],
      root: path.join(project.root, "app"),
      ssr: true,
    });

    expect(code).toContain("content/posts/hello.md");
    await expect(
      readFile(path.join(project.root, ".tomekit", "content.d.ts"), "utf-8")
    ).resolves.toContain('  "posts": "hello";');
  });

  it("fails on broken content even when nothing imports it", async () => {
    const project = await createProject({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "src/main.ts": "export const answer = 42;\n",
      "tomekit.config.ts": config,
    });

    const result = buildOnce({
      input: "src/main.ts",
      plugins: [tomekit()],
      root: project.root,
      ssr: true,
    });

    await expect(result).rejects.toThrow("1 content file has errors:");
    // The bundler wraps plugin errors and keeps the originals under `errors`.
    await expect(result).rejects.toHaveProperty(
      ["errors", 0, "name"],
      "BrokenContentError"
    );
  });
});

async function startWatchBuild(post: string) {
  const project = await createProject({
    "content/posts/hello.md": post,
    "src/main.ts":
      'import { posts } from "tomekit/content";\nexport default posts.slugs();\n',
    "tomekit.config.ts": config,
  });

  const watcher = await build({
    build: {
      rolldownOptions: { input: "src/main.ts" },
      ssr: true,
      watch: {},
    },
    configFile: false,
    logLevel: "silent",
    plugins: [tomekit()],
    root: project.root,
  });

  if (!("close" in watcher)) {
    throw new Error("vite build --watch returned no watcher");
  }

  onTestFinished(async () => {
    await watcher.close();
  });

  async function bundle() {
    return await readFile(path.join(project.root, "dist", "main.js"), "utf-8");
  }

  return { bundle, project, watcher };
}

describe("vite build --watch", () => {
  it("rebuilds the bundle when content changes", async () => {
    const { bundle, project } = await startWatchBuild(HELLO);

    await expect.poll(bundle).toContain("hello");

    await project.write({ "content/posts/later.md": LATER });

    await expect.poll(bundle).toContain("later");
  });

  it("builds once content that was broken from the start is fixed", async () => {
    const { bundle, project, watcher } = await startWatchBuild(
      "---\ntitle: 1\n---\n"
    );

    const events: string[] = [];
    watcher.on("event", (event) => {
      events.push(event.code);
    });

    await expect.poll(() => events).toContain("ERROR");

    await project.write({ "content/posts/hello.md": HELLO });

    await expect.poll(bundle, { timeout: 5000 }).toContain("hello");
  });
});

describe("tomekit/content without the plugin", () => {
  it("fails with a message that names the missing plugin", async () => {
    await expect(import("../src/content")).rejects.toThrow(
      "tomekit() Vite plugin"
    );
  });
});
