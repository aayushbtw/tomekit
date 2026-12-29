import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { build, createLogger, createServer } from "vite";
import type { HotPayload, ServerOptions, ViteDevServer } from "vite";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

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

/** A build with assets as files, never inlined, so each image keeps its URL. */
async function bundleImages(root: string, input: string, ssr: boolean) {
  const output = await build({
    build: {
      assetsInlineLimit: 0,
      rolldownOptions: { input },
      ssr,
      write: false,
    },
    configFile: false,
    logLevel: "silent",
    plugins: [tomekit()],
    root,
  });

  const chunks = [output]
    .flat()
    .flatMap((result) => ("output" in result ? result.output : []));

  return {
    assets: chunks.flatMap((chunk) =>
      chunk.type === "asset" ? [chunk.fileName] : []
    ),
    code: chunks.map((chunk) => ("code" in chunk ? chunk.code : "")).join("\n"),
  };
}

function pages(...metadata: object[]) {
  return JSON.stringify(
    metadata.map((entry, index) => ({ metadata: entry, slug: String(index) }))
  );
}

interface Post {
  metadata: { date: Date; title: string };
}

interface Posts {
  documents: () => readonly Post[];
  get: (slug: string) => Post | undefined;
}

interface Collections {
  get: (name: string) => Posts | undefined;
  has: (name: string) => boolean;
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

  it("serves collection names, and nothing for an unknown name", async () => {
    const { server: dev } = await start({ "content/posts/hello.md": HELLO });

    const collections = await loadCollections(dev);

    expect(collections.names()).toStrictEqual(["posts"]);
    expect(collections.has("posts")).toBe(true);
    expect(collections.get("drafts")).toBeUndefined();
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

  it("reloads the browser when content changes, even though only server code imports it", async () => {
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
        await project.write({ "content/posts/later.md": LATER });

        return sent.some(({ type }) => type === "full-reload");
      })
      .toBeTruthy();

    // Lets the rebuild finish before the project is deleted.
    await loadPosts(dev);
  });

  it("ignores changes to files outside the collection", async () => {
    const { project, server: dev } = await start({
      "content/posts/hello.md": HELLO,
    });

    await loadPosts(dev);

    await project.write({ "content/posts/later.txt": LATER });

    await expect
      .poll(async () => {
        await project.write({ "content/posts/later.md": LATER });
        const posts = await loadPosts(dev);

        return posts.documents();
      })
      .toHaveLength(2);
    expect(globalThis.tomekitRuns).toBe(2);
  });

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

  it("reruns a loader when a file it watches changes", async () => {
    const { project, server: dev } = await start({
      "data/pages.json": pages({ title: "One" }),
      "tomekit.config.ts": loaderConfig,
    });

    const collections = await loadCollections(dev);
    const before = collections.get("pages")?.get("0");

    expect(before?.metadata.title).toBe("One");

    await expect
      .poll(async () => {
        await project.write({ "data/pages.json": pages({ title: "Two" }) });
        const reloaded = await loadCollections(dev);

        return reloaded.get("pages")?.get("0")?.metadata.title;
      })
      .toBe("Two");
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

  it("writes types for tomekit/content into .tomekit", async () => {
    const { project } = await start({ "content/posts/hello.md": HELLO });

    await expect
      .poll(
        async () =>
          await readFile(
            path.join(project.root, ".tomekit", "content.d.ts"),
            "utf-8"
          )
      )
      .toContain('  "posts": "hello";');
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

describe("vite build", () => {
  it("fails with every broken file", async () => {
    const project = await createProject({
      "content/posts/a.md": "---\ntitle: A\n---\n",
      "content/posts/b.md": "---\ndate: 2026-03-27\n---\n",
      "src/read.ts": 'export { collections } from "tomekit/content";\n',
      "tomekit.config.ts": config,
    });

    const result = build({
      build: {
        rolldownOptions: { input: "src/read.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
    });

    await expect(result).rejects.toThrow(
      /2 content files have errors:\ncontent\/posts\/a\.md:2:1: date: .*\ncontent\/posts\/b\.md:2:1: title: /u
    );
  });

  it("fails on a reference to a slug no document has", async () => {
    const project = await createProject({
      "content/authors/ada.md": "Ada\n",
      "content/posts/a.md": "---\nauthor: adaa\n---\n",
      "src/main.ts": "export const answer = 42;\n",
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    authors: { loader: directory("content/authors"), schema: z.object({}) },
    posts: { loader: directory("content/posts"), schema: z.object({ author: z.string() }) },
  },
  references: { posts: { author: "authors" } },
});
`,
    });

    const result = build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
    });

    await expect(result).rejects.toThrow(
      '1 content file has errors:\ncontent/posts/a.md:2:1: author: no document in collection "authors" has the slug "adaa".'
    );
  });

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

    const output = await build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
    });

    const code = [output]
      .flat()
      .flatMap((result) => ("output" in result ? result.output : []))
      .map((chunk) => ("code" in chunk ? chunk.code : ""))
      .join("\n");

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

    const output = await build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
    });

    const chunks = [output]
      .flat()
      .flatMap((result) => ("output" in result ? result.output : []))
      .flatMap((chunk) => ("code" in chunk ? [chunk] : []));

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

    const output = await build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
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
    });

    const chunks = [output]
      .flat()
      .flatMap((result) => ("output" in result ? result.output : []))
      .flatMap((chunk) => ("code" in chunk ? [chunk] : []));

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

    const output = await build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit({ config: "tomekit.blog.ts", root: ".." })],
      root: path.join(project.root, "app"),
    });

    const code = [output]
      .flat()
      .flatMap((result) => ("output" in result ? result.output : []))
      .map((chunk) => ("code" in chunk ? chunk.code : ""))
      .join("\n");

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

    const result = build({
      build: {
        rolldownOptions: { input: "src/main.ts" },
        ssr: true,
        write: false,
      },
      configFile: false,
      logLevel: "silent",
      plugins: [tomekit()],
      root: project.root,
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
  onTestFinished(() => {
    globalThis.tomekitRuns = 0;
  });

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
    try {
      return await readFile(
        path.join(project.root, "dist", "main.js"),
        "utf-8"
      );
    } catch {
      return "";
    }
  }

  return { bundle, project, watcher };
}

describe("vite build --watch", () => {
  it("rebuilds the bundle when content changes", async () => {
    const { bundle, project } = await startWatchBuild(HELLO);

    await expect.poll(bundle).toContain("hello");

    await project.write({ "content/posts/later.md": LATER });

    await expect.poll(bundle, { timeout: 5000 }).toContain("later");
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
