import { execFileSync } from "node:child_process";
import {
  open as openFile,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { ContentBuilder } from "../src/builder";
import type { BuilderOptions } from "../src/builder";
import { ConfigLoadError } from "../src/errors";
import type { LoadContext } from "../src/index";
import { isFunction, isObject } from "../src/kind";
import { createProject, jpeg, png, SOURCE } from "./project";

// Counts `load` runs on `globalThis`, which the config shares with the test
// even though Vite imports it separately.
const config = `
import { z } from "zod";
import { defineCollection, defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: defineCollection({
      loader: {
        load: ({ watch }) => {
          globalThis.tomekitLoads = (globalThis.tomekitLoads ?? 0) + 1;
          watch("data/*.json");
          return { entries: [{ slug: "one" }] };
        },
      },
      schema: z.object({}),
    }),
    posts: defineCollection({
      loader: directory("content/posts", { files: ["**/*.md", "!drafts/**"] }),
      schema: z.object({ title: z.string() }),
    }),
  },
});
`;

const referencing = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    authors: { loader: directory("content/authors"), schema: z.object({}) },
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ author: z.string() }),
    },
  },
  references: { posts: { author: "authors" } },
});
`;

// Entries from data files keep their order, so the first page to hold a permalink is known.
const uniqueConfig = `
import { z } from "zod";
import { defineConfig, file } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    links: { loader: file("data/links.yaml"), schema: z.object({ to: z.string() }) },
    pages: {
      loader: file("data/pages.yaml"),
      schema: z.object({ draft: z.boolean().optional(), permalink: z.string(), title: z.string() }),
      transform: ({ metadata }, { skip }) => (metadata.draft ? skip("draft") : {}),
    },
  },
  references: { links: { to: "pages" } },
  unique: { pages: ["permalink"] },
});
`;

// Waits on `globalThis.tomekitGate`, so a test can change a file while `load` runs.
const gated = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: {
      loader: {
        load: async ({ watch }) => {
          globalThis.tomekitLoads = (globalThis.tomekitLoads ?? 0) + 1;
          const run = globalThis.tomekitLoads;
          watch("data/*.json");
          await globalThis.tomekitGate;
          return { entries: [{ slug: \`run\${run}\` }] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

// Fails to import once `globalThis.tomekitGate` resolves.
const failingConfig = `
globalThis.tomekitStarted = true;
await globalThis.tomekitGate;
throw new Error("typo in config");
`;

function titling(title: string): string {
  return `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

globalThis.tomekitStarted = true;
await globalThis.tomekitGate;

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: () => ({ metadata: { title: ${JSON.stringify(title)} } }),
    },
  },
});
`;
}

const countedConfig = `globalThis.tomekitImports = (globalThis.tomekitImports ?? 0) + 1;\n${config}`;

const watchingEach = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: {
      loader: {
        load: ({ watch }) => {
          for (let index = 0; index < 50; index += 1) watch(\`data/\${index}.json\`);
          return { entries: [] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

const sharing = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    drafts: { loader: directory("content", { files: ["**/*.md", "!api/**"] }), schema: z.object({}) },
    posts: { loader: directory("content", { files: ["**/*.{md,yaml}", "!api/**", "!drafts/**"] }), schema: z.object({}) },
  },
});
`;

const watching = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    file: {
      loader: {
        load: ({ watch }) => {
          watch("data/site.json");
          return { entries: [] };
        },
      },
      schema: z.object({}),
    },
    plain: { loader: { load: () => ({ entries: [] }) }, schema: z.object({}) },
  },
});
`;

// \`directory()\` leaves \`content/api\` out, and the loader around it watches that folder itself.
const composed = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

const pages = directory("content", { files: ["**/*.md", "!api/**"] });

export default defineConfig({
  collections: {
    docs: {
      loader: {
        load: async (context) => {
          const written = await pages.load(context);
          context.watch("content/api/*.md");
          return written;
        },
      },
      schema: z.object({}),
    },
  },
});
`;

// Watches on its first run and throws before watching on every later one.
const breaking = `
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    data: {
      loader: {
        load: ({ watch }) => {
          globalThis.tomekitLoads = (globalThis.tomekitLoads ?? 0) + 1;
          if (globalThis.tomekitLoads > 1) throw new Error("broken data");
          watch("data/*.json");
          return { entries: [] };
        },
      },
      schema: z.object({}),
    },
  },
});
`;

// Counts transform runs, and returns a Date and `dev`, so a cached result must keep both.
const transforming = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};
import { suffix } from "./suffix.ts";

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ draft: z.boolean().optional(), title: z.string() }),
      transform: ({ metadata }, { dev, skip }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return metadata.draft
          ? skip("draft")
          : { metadata: { ...metadata, date: new Date(0), dev, title: metadata.title + suffix } };
      },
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
      schema: z.object({ draft: z.boolean().optional(), title: z.string() }),
      transform: async ({ metadata, slug }, { readFile, skip }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return metadata.draft
          ? skip("draft")
          : { body: await readFile(\`snippets/\${slug}.ts\`, "utf-8") };
      },
    },
  },
});
`;

const valueAndTextModules = `
import { z } from "zod";
import { defineConfig, directory, textModule, valueModule } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    pages: {
      loader: { load: () => ({ entries: [{ body: "# From a CMS\\n", slug: "cms" }] }) },
      schema: z.object({}),
      transform: ({ body }) => ({ body: textModule(body, "mdx") }),
    },
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ draft: z.boolean().optional(), title: z.string() }),
      transform: ({ body, metadata }, { skip }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return metadata.draft ? skip() : { body: valueModule("<p>" + body.trim() + "</p>") };
      },
    },
  },
});
`;

const imaging = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ cover: z.string().optional(), draft: z.boolean().optional(), title: z.string() }),
      transform: async ({ metadata }, { image, skip }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        if (metadata.draft) return skip("draft");

        return metadata.cover === undefined ? {} : { metadata: { ...metadata, cover: await image(metadata.cover) } };
      },
    },
  },
});
`;

declare global {
  var tomekitGate: Promise<void> | undefined;
  var tomekitImports: number | undefined;
  var tomekitLoads: number | undefined;
  var tomekitStarted: boolean | undefined;
  var tomekitTransforms: number | undefined;
}

/** Sets `globalThis.tomekitGate` and returns the function that opens it. */
function gate() {
  let open: (() => void) | undefined;

  // oxlint-disable-next-line promise/avoid-new -- `Promise.withResolvers` needs lib ES2024, and the package targets ES2023.
  globalThis.tomekitGate = new Promise<void>((resolve) => {
    open = resolve;
  });

  return () => {
    open?.();
  };
}

async function configStarted() {
  await vi.waitFor(
    () => {
      expect(globalThis.tomekitStarted).toBe(true);
    },
    { timeout: 5000 }
  );
}

const HELLO = "---\ntitle: Hello\n---\n";

async function createBuilder(
  files: Record<string, string | Uint8Array>,
  { onWatch }: Pick<BuilderOptions, "onWatch"> = {}
) {
  onTestFinished(() => {
    globalThis.tomekitGate = undefined;
    globalThis.tomekitImports = 0;
    globalThis.tomekitLoads = 0;
    globalThis.tomekitStarted = false;
    globalThis.tomekitTransforms = 0;
  });

  const project = await createProject({
    "tomekit.config.ts": config,
    ...files,
  });

  const builder = new ContentBuilder({
    configPath: path.join(project.root, "tomekit.config.ts"),
    dev: false,
    onWatch,
    rebuilds: true,
    root: project.root,
  });

  function changed(file: string) {
    return builder.changed(path.join(project.root, file));
  }

  return { builder, changed, project };
}

describe(ContentBuilder, () => {
  it("shares one build between callers until something changes", async () => {
    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
    });

    const [first, second] = await Promise.all([builder.load(), builder.load()]);

    expect(first).toBe(second);

    await project.write({
      "content/posts/later.md": "---\ntitle: Later\n---\n",
    });
    changed("content/posts/later.md");
    const next = await builder.load();

    expect(next).not.toBe(first);
    expect(next.code()).toContain('"later"');
  });

  it("retries a config that failed to load on the next call", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": 'throw new Error("typo in config");\n',
    });

    await expect(builder.load()).rejects.toThrow(ConfigLoadError);

    await project.write({ "tomekit.config.ts": config });
    const build = await builder.load();

    expect(build.code()).toContain(
      "export const posts = /*#__PURE__*/_createCollection("
    );
  });

  it("keeps broken files out of the module and in the errors", async () => {
    const { builder } = await createBuilder({
      "content/posts/broken.md": "---\ntitle: 1\n---\n",
      "content/posts/hello.md": HELLO,
    });

    const build = await builder.load();

    expect(build.code()).toContain('"hello"');
    expect(build.code()).not.toContain('"broken"');
    expect(build.errors.map((error) => error.file)).toStrictEqual([
      "content/posts/broken.md",
    ]);
  });

  it("tells changes that matter from the rest", async () => {
    const { builder, changed } = await createBuilder({
      "content/posts/hello.md": HELLO,
    });

    await builder.load();

    const files = [
      "content/posts/notes.txt",
      "content/pages/about.md",
      "content/posts/drafts/wip.md",
      "content/posts/new.md",
      "data/pages.json",
      "tomekit.config.ts",
    ];

    expect(
      Object.fromEntries(files.map((file) => [file, changed(file)]))
    ).toStrictEqual({
      "content/pages/about.md": false,
      "content/posts/drafts/wip.md": false,
      "content/posts/new.md": true,
      "content/posts/notes.txt": false,
      "data/pages.json": true,
      "tomekit.config.ts": true,
    });
  });

  it("reruns a loader only when a file it watches or the config changes", async () => {
    const { builder, changed } = await createBuilder({
      "content/posts/hello.md": HELLO,
    });

    await builder.load();
    changed("content/posts/new.md");
    await builder.load();

    expect(globalThis.tomekitLoads).toBe(1);

    changed("data/pages.json");
    await builder.load();

    expect(globalThis.tomekitLoads).toBe(2);

    changed("tomekit.config.ts");
    await builder.load();

    expect(globalThis.tomekitLoads).toBe(3);
  });

  it("watches the config and where each loader's globs start", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
    });

    await builder.load();

    expect(builder.watchFiles).toStrictEqual(
      expect.arrayContaining([
        path.join(project.root, "tomekit.config.ts"),
        path.join(project.root, "content/posts"),
        path.join(project.root, "data"),
      ])
    );
  });

  it("reads glob characters in the root, a `directory()` folder and a `file()` path literally", async () => {
    const app = "sites/{a,b} [old] (1)";

    const { root } = await createProject({
      [`${app}/content/[lang]/{a,b}/hello.md`]: HELLO,
      [`${app}/data/(site) [en].yaml`]: "hello:\n  title: Hello\n",
      [`${app}/tomekit.config.ts`]: `
import { z } from "zod";
import { defineConfig, directory, file } from ${JSON.stringify(SOURCE)};

const schema = z.object({ title: z.string() });

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/[lang]/{a,b}", { files: ["**/*.md", "!drafts/**"] }),
      schema,
    },
    site: { loader: file("data/(site) [en].yaml"), schema },
  },
});
`,
    });

    const folder = path.join(root, app, "content/[lang]/{a,b}");
    const dataFile = path.join(root, app, "data/(site) [en].yaml");

    const builder = new ContentBuilder({
      configPath: path.join(root, app, "tomekit.config.ts"),
      dev: false,
      rebuilds: true,
      root: path.join(root, app),
    });

    const { errors } = await builder.load();

    expect(errors).toStrictEqual([]);
    expect(builder.watchFiles).toStrictEqual(
      expect.arrayContaining([folder, dataFile])
    );
    expect({
      dataFile: builder.changed(dataFile),
      draft: builder.changed(path.join(folder, "drafts/new.md")),
      post: builder.changed(path.join(folder, "guides/new.md")),
    }).toStrictEqual({ dataFile: true, draft: false, post: true });
  });

  it("watches a `directory()` folder and a `file()` path that start with `!`", async () => {
    const { root } = await createProject({
      "!data/site.yaml": "hello:\n  title: Hello\n",
      "!posts/hello.md": HELLO,
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory, file } from ${JSON.stringify(SOURCE)};

const schema = z.object({ title: z.string() });

export default defineConfig({
  collections: {
    posts: { loader: directory("./!posts", { files: ["**/*.md", "!drafts/**"] }), schema },
    site: { loader: file("!data/site.yaml"), schema },
  },
});
`,
    });

    const builder = new ContentBuilder({
      configPath: path.join(root, "tomekit.config.ts"),
      dev: false,
      rebuilds: true,
      root,
    });

    const { errors } = await builder.load();

    expect(errors).toStrictEqual([]);
    expect({
      dataFile: builder.changed(path.join(root, "!data/site.yaml")),
      draft: builder.changed(path.join(root, "!posts/drafts/new.md")),
      post: builder.changed(path.join(root, "!posts/new.md")),
    }).toStrictEqual({ dataFile: true, draft: false, post: true });
  });

  it("watches a folder with Windows paths", async () => {
    onTestFinished(() => {
      vi.doUnmock("node:path");
      vi.doUnmock("vite");
      vi.resetModules();
    });
    vi.resetModules();
    // oxlint-disable-next-line unicorn/import-style -- names the module to mock, imports nothing.
    vi.doMock(import("node:path"), () => ({
      ...path.win32,
      default: path.win32,
    }));

    const { directory } = await import("../src/directory");
    const posts = directory("content/posts");
    let loaded = false;

    const loader = {
      load: async (context: LoadContext) => {
        await posts.load(context);
        loaded = true;

        // Never settles, so the build stops before it writes to `C:\proj`, which macOS and Linux would create in the current folder.
        return await Promise.race<never>([]);
      },
    };

    // oxlint-disable-next-line vitest/prefer-import-in-mock -- `import()` type-checks the stub, and `runnerImport` is generic, so none fits.
    vi.doMock("vite", () => ({
      runnerImport: () => ({
        dependencies: [],
        module: {
          default: { collections: { posts: { loader, schema: z.object({}) } } },
        },
      }),
    }));

    const { ContentBuilder: WindowsBuilder } = await import("../src/builder");

    const builder = new WindowsBuilder({
      configPath: "C:\\proj\\tomekit.config.ts",
      dev: true,
      rebuilds: true,
      root: "C:\\proj",
    });

    void builder.load();

    await expect.poll(() => loaded).toBe(true);

    expect(builder.watchFiles).toContain("C:\\proj\\content\\posts");
    expect(builder.changed("C:\\proj\\content\\posts\\a.md")).toBe(true);
  });

  it("lets a watcher skip only what every collection watching a folder leaves out", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": sharing,
    });

    await builder.load();

    expect(builder.watchTargets).toContainEqual({
      dotNames: false,
      ignore: [path.join(project.root, "content/api/**")],
      path: path.join(project.root, "content"),
    });
  });

  it("gives a watcher each file once per build and once after it, however many watch calls a loader makes", async () => {
    const watched: string[] = [];

    const { builder, project } = await createBuilder(
      { "tomekit.config.ts": watchingEach },
      {
        onWatch: (targets) => {
          watched.push(...targets.map((target) => target.path));
        },
      }
    );

    await builder.load();

    const first = path.join(project.root, "data/0.json");

    expect(watched.filter((file) => file === first)).toHaveLength(2);
  });

  it("gives a watcher the patterns every collection shares, also when only one of them loads again", async () => {
    const ignored: (readonly string[])[] = [];

    const { builder, changed, project } = await createBuilder(
      { "content/posts/hello.md": HELLO, "tomekit.config.ts": sharing },
      {
        onWatch: (targets) => {
          ignored.push(
            ...targets.flatMap(({ ignore, path: target }) =>
              path.basename(target) === "content" ? [ignore] : []
            )
          );
        },
      }
    );

    await builder.load();
    ignored.length = 0;
    changed("content/posts/only-posts.yaml");
    await builder.load();

    expect(ignored.length).toBeGreaterThan(0);
    expect(new Set(ignored.flat())).toStrictEqual(
      new Set([path.join(project.root, "content/api/**")])
    );
  });

  it("leaves out a document whose reference breaks, until the other collection has the slug", async () => {
    const { builder, changed, project } = await createBuilder({
      "content/authors/ada.md": "Ada\n",
      "content/posts/hello.md": "---\nauthor: ada\n---\n",
      "content/posts/typo.md": "---\nauthor: adaa\n---\n",
      "tomekit.config.ts": referencing,
    });

    const broken = await builder.load();
    const types = path.join(project.root, ".tomekit", "content.d.ts");

    expect({
      errors: broken.errors.map((error) => error.message),
      hello: broken.code().includes('"hello"'),
      typo: broken.code().includes('"typo"'),
    }).toStrictEqual({
      errors: [
        'content/posts/typo.md:2:1: author: no document in collection "authors" has the slug "adaa". Fix the slug, or add a document with it to "authors"',
      ],
      hello: true,
      typo: false,
    });
    await expect(readFile(types, "utf-8")).resolves.toContain(
      '  "posts": "hello";'
    );

    await project.write({ "content/authors/adaa.md": "Adaa\n" });
    changed("content/authors/adaa.md");
    const fixed = await builder.load();

    expect(fixed.errors).toStrictEqual([]);
    expect(fixed.code()).toContain('"typo"');
    await expect(readFile(types, "utf-8")).resolves.toContain(
      '  "posts": "hello" | "typo";'
    );
  });

  it("leaves out a page that repeats a permalink, and a link to it, but not pages that share one with a skipped or broken page", async () => {
    const { builder, project } = await createBuilder({
      "data/links.yaml": "- slug: home\n  to: copy\n",
      "data/pages.yaml": [
        "- { slug: draft, draft: true, permalink: /x, title: Draft }",
        "- { slug: broken, permalink: /y }",
        "- { slug: about, permalink: /about, title: About }",
        "- { slug: copy, permalink: /about, title: Copy }",
        "- { slug: later, permalink: /x, title: Later }",
        "- { slug: other, permalink: /y, title: Other }",
        "",
      ].join("\n"),
      "tomekit.config.ts": uniqueConfig,
    });

    const build = await builder.load();

    const types = await readFile(
      path.join(project.root, ".tomekit", "content.d.ts"),
      "utf-8"
    );

    expect({
      errors: build.errors.map((error) => error.message),
      links: types.includes('  "links": never;'),
      pages: types.includes('  "pages": "about" | "later" | "other";'),
    }).toStrictEqual({
      errors: [
        expect.stringMatching(/^data\/pages\.yaml:2:\d+: title: /u),
        'data/pages.yaml:4:17: permalink: "/about" is already used by pages.get("about"). Change one of them',
        'data/links.yaml:2:3: to: "copy" in collection "pages" has errors, so it is left out. Fix those first',
      ],
      links: true,
      pages: true,
    });
  });

  it("watches a plain file pattern, and nothing for a loader without watch", async () => {
    const { builder, changed, project } = await createBuilder({
      "tomekit.config.ts": watching,
    });

    await builder.load();

    expect(builder.watchFiles).toContain(
      path.join(project.root, "data/site.json")
    );
    expect(changed("data/site.json")).toBe(true);
    expect(changed("data/other.json")).toBe(false);
  });

  it("watches a file a transform read, and rebuilds when it changes", async () => {
    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "snippets/hello.ts": "one",
      "tomekit.config.ts": reading,
    });

    const first = await builder.load();
    await project.write({ "snippets/hello.ts": "two!" });

    expect({
      changed: changed("snippets/hello.ts"),
      watched: builder.watchFiles.includes(
        path.join(project.root, "snippets/hello.ts")
      ),
    }).toStrictEqual({ changed: true, watched: true });

    const next = await builder.load();

    expect(first.code()).toContain('"one"');
    expect(next.code()).toContain('"two!"');
  });

  it("leaves files out only for the watch call that excluded them", async () => {
    const { builder, changed } = await createBuilder({
      "content/guide.md": HELLO,
      "tomekit.config.ts": composed,
    });

    await builder.load();

    expect(changed("content/api/types.md")).toBe(true);
    expect(changed("content/guide.md")).toBe(true);
    expect(changed("content/api/types.txt")).toBe(false);
  });

  it("keeps watching after a load throws before it calls watch", async () => {
    const { builder, changed } = await createBuilder({
      "tomekit.config.ts": breaking,
    });

    await builder.load();
    changed("data/pages.json");
    const broken = await builder.load();

    expect(broken.errors.map((error) => error.message)).toStrictEqual([
      "data: the loader failed: broken data",
    ]);
    expect(changed("data/pages.json")).toBe(true);
  });

  it("waits for the build after a change that made the running one stale", async () => {
    const release = gate();

    const { builder, changed } = await createBuilder({
      "tomekit.config.ts": gated,
    });

    const stale = builder.load();

    await expect.poll(() => globalThis.tomekitLoads).toBe(1);

    changed("data/pages.json");
    release();

    const first = await stale;

    expect(first.code()).toContain('"run2"');
    await expect(builder.load()).resolves.toBe(first);
  }, 15_000);

  it("keeps the config and build that replaced one still failing to import", async () => {
    const release = gate();

    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": failingConfig,
    });

    const failing = builder.load();

    await expect.poll(() => globalThis.tomekitStarted).toBe(true);

    await project.write({ "tomekit.config.ts": countedConfig });
    changed("tomekit.config.ts");
    const replacing = await builder.load();
    release();

    await expect(failing).resolves.toBe(replacing);
    await expect(builder.load()).resolves.toBe(replacing);

    changed("content/posts/new.md");
    await builder.load();

    expect(globalThis.tomekitImports).toBe(1);
  }, 15_000);

  it("serves the new config when it is saved while the old one imports", async () => {
    const release = gate();

    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": titling("old"),
    });

    const loading = builder.load();
    await configStarted();
    await project.write({ "tomekit.config.ts": titling("new") });
    changed("tomekit.config.ts");
    release();

    const build = await loading;

    expect(build.code()).toContain('"new"');
  }, 15_000);

  it("watches a file the config imports that was broken from the start", async () => {
    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "suffix.ts": "export const suffix = ;",
      "tomekit.config.ts": transforming,
    });

    await expect(builder.load()).rejects.toThrow(ConfigLoadError);
    expect(builder.watchFiles).toContain(path.join(project.root, "suffix.ts"));

    await project.write({ "suffix.ts": 'export const suffix = "!";' });

    expect(changed("suffix.ts")).toBe(true);

    const build = await builder.load();

    expect(build.code()).toContain('"Hello!"');
  }, 15_000);

  it("writes a module to .tomekit that imports nothing and serves the same documents", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
    });

    const build = await builder.load();
    const file = path.join(project.root, ".tomekit", "content.js");
    const code = await readFile(file, "utf-8");

    expect(code).toBe(build.code());
    expect(code).not.toMatch(/\bimport\b/u);

    // Evaluated by Node, not Vite, as a script outside the plugin would.
    const content: unknown = await import(
      /* @vite-ignore */
      `data:text/javascript,${encodeURIComponent(code)}`
    );

    expect(content).toHaveProperty("posts");
    expect(content).toHaveProperty("collections");
  });

  it("lists a module that several documents share once in content-modules.js", async () => {
    const { builder, project } = await createBuilder({
      "content/notes/a.md": "",
      "content/posts/a.md": "",
      "content/shared.js": "export default 1;\n",
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory, fileModule } from ${JSON.stringify(SOURCE)};

const shared = { schema: z.object({}), transform: () => ({ body: fileModule("content/shared.js") }) };

export default defineConfig({
  collections: {
    notes: { loader: directory("content/notes"), ...shared },
    posts: { loader: directory("content/posts"), ...shared },
  },
});
`,
    });

    await builder.load();

    const code = await readFile(
      path.join(project.root, ".tomekit", "content-modules.js"),
      "utf-8"
    );

    expect(code.split('import("../content/shared.js")')).toHaveLength(2);
  });

  it("imports each image from the generated module, with src bound to the import", async () => {
    const { builder } = await createBuilder({
      "content/posts/a.md": "---\ntitle: A\ncover: ./a.png\n---\n",
      "content/posts/a.png": png(1200, 630),
      "content/posts/b.md": "---\ntitle: B\ncover: ../shared.jpg\n---\n",
      "content/posts/c.md": "---\ntitle: C\ncover: ./a.png\n---\n",
      "content/shared.jpg": jpeg(800, 600),
      "tomekit.config.ts": imaging,
    });

    const build = await builder.load();
    const { images } = build;
    const code = build.code();

    const imports = [
      ...code.matchAll(/^import (?<binding>\w+) from (?<specifier>.+);$/gmu),
    ].map((match) => match.groups ?? {});

    const [png1200, jpeg800] = imports.map(({ binding }) => binding);

    expect({
      images,
      specifiers: imports.map(({ specifier }) => specifier),
    }).toStrictEqual({
      images: ["content/posts/a.png", "content/shared.jpg"],
      specifiers: ['"../content/posts/a.png"', '"../content/shared.jpg"'],
    });
    expect(code.split(`["src"]:${png1200},`)).toHaveLength(3);
    expect(code).toContain(
      `["cover"]:{["format"]:"jpg",["height"]:600,["src"]:${jpeg800},["width"]:800}`
    );
  });

  it("warns about an unmapped tsconfig only on the first build", async () => {
    const { builder, changed } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tsconfig.json": '{ "compilerOptions": { "strict": true } }',
    });

    const first = await builder.load();
    changed("content/posts/hello.md");
    const second = await builder.load();

    expect(first.warnings).toStrictEqual([
      expect.stringContaining('tsconfig.json does not map "tomekit/content"'),
    ]);
    expect(second.warnings).toStrictEqual([]);
  });

  it("warns about an unmapped tsconfig on the build after a stale first one", async () => {
    const release = gate();

    const { builder, changed } = await createBuilder({
      "tomekit.config.ts": gated,
      "tsconfig.json": '{ "compilerOptions": { "strict": true } }',
    });

    const first = builder.load();

    await expect.poll(() => globalThis.tomekitLoads).toBe(1);

    changed("data/pages.json");
    release();

    await expect(first).resolves.toMatchObject({
      warnings: [
        expect.stringContaining('tsconfig.json does not map "tomekit/content"'),
      ],
    });
  });

  it("warns about an unmapped tsconfig when a change lands while the first build reads it", async () => {
    const release = gate();

    const { builder, changed, project } = await createBuilder({
      "tomekit.config.ts": gated,
    });

    const tsconfig = path.join(project.root, "tsconfig.json");
    const first = builder.load();

    await expect.poll(() => globalThis.tomekitLoads).toBe(1);

    // Opening a named pipe to write waits for its reader, which then waits for the text.
    execFileSync("mkfifo", [tsconfig]);
    release();
    const pipe = await openFile(tsconfig, "w");
    await rm(tsconfig);
    await writeFile(tsconfig, "{}");
    changed("data/pages.json");
    await pipe.writeFile("{}");
    await pipe.close();

    await expect(first).resolves.toMatchObject({
      warnings: [
        expect.stringContaining('tsconfig.json does not map "tomekit/content"'),
      ],
    });
    expect(globalThis.tomekitLoads).toBe(2);

    changed("data/pages.json");

    await expect(builder.load()).resolves.toMatchObject({ warnings: [] });
  }, 15_000);
});

function isImportModule(
  value: unknown
): value is { importModule: (module: string) => Promise<object> } {
  return (
    isObject(value) && "importModule" in value && isFunction(value.importModule)
  );
}

async function generatedModules(root: string) {
  const entries = await readdir(path.join(root, ".tomekit", "modules"), {
    recursive: true,
    withFileTypes: true,
  });

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(
        path.join(root, ".tomekit", "modules"),
        path.join(entry.parentPath, entry.name)
      )
    )
    .toSorted();
}

describe("generated modules", () => {
  it("writes each to .tomekit/modules, where only importModule loads it", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": `${HELLO}Hello body\n`,
      "tomekit.config.ts": valueAndTextModules,
    });

    const build = await builder.load();
    const { errors } = build;
    const code = build.code();
    const post = /\.tomekit\/modules\/posts\/hello\.[\da-f]+\.js/u.exec(code);
    const page = /\.tomekit\/modules\/pages\/cms\.[\da-f]+\.mdx/u.exec(code);

    const modules: unknown = await import(
      /* @vite-ignore */
      pathToFileURL(path.join(project.root, ".tomekit", "content-modules.js"))
        .href
    );

    expect(errors).toStrictEqual([]);
    expect(code).not.toContain("Hello body");
    expect(isImportModule(modules)).toBe(true);
    await expect(
      isImportModule(modules) ? modules.importModule(String(post)) : undefined
    ).resolves.toHaveProperty("default", "<p>Hello body</p>");
    await expect(
      readFile(path.join(project.root, String(page)), "utf-8")
    ).resolves.toBe("# From a CMS\n");
  });

  it("removes one once its slug is renamed or skipped, or when no document points at it", async () => {
    const { builder, changed, project } = await createBuilder({
      ".tomekit/modules/posts/old.js": "export default 1;\n",
      "content/posts/draft.md": "---\ntitle: Draft\n---\n",
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": valueAndTextModules,
    });

    await builder.load();
    const before = await generatedModules(project.root);

    await rm(path.join(project.root, "content/posts/hello.md"));
    await project.write({
      "content/posts/draft.md": "---\ntitle: Draft\ndraft: true\n---\n",
      "content/posts/hi.md": HELLO,
    });
    changed("content/posts/hello.md");
    await builder.load();

    expect(before).toStrictEqual([
      expect.stringMatching(/^pages\/cms\./u),
      expect.stringMatching(/^posts\/draft\./u),
      expect.stringMatching(/^posts\/hello\./u),
    ]);
    await expect(generatedModules(project.root)).resolves.toStrictEqual([
      before[0],
      expect.stringMatching(/^posts\/hi\./u),
    ]);
  });

  it("imports the images a value module holds, also when a new process reads it from the cache", async () => {
    const { root, write } = await createCachedProject({
      "content/posts/a.png": png(1200, 630),
      "content/posts/hello.md": "---\ntitle: Hello\ncover: ./a.png\n---\n",
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory, valueModule } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ cover: z.string().optional(), draft: z.boolean().optional(), title: z.string() }),
      transform: async ({ metadata }, { image, skip }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return metadata.draft ? skip() : { body: valueModule({ cover: await image(metadata.cover) }) };
      },
    },
  },
});
`,
    });

    const cold = await buildInNewProcess(root);
    await write({
      "content/posts/draft.md": "---\ntitle: D\ndraft: true\n---\n",
    });
    const warm = await buildInNewProcess(root);

    const [module] = await generatedModules(root);
    const file = path.join(root, ".tomekit", "modules", String(module));
    const text = await readFile(file, "utf-8");

    const { binding, specifier } =
      /^import (?<binding>\w+) from "(?<specifier>.+)";$/mu.exec(text)
        ?.groups ?? {};

    expect({ cold: cold.images, warm: warm.images }).toStrictEqual({
      cold: ["content/posts/a.png"],
      warm: ["content/posts/a.png"],
    });
    expect(warm.transforms).toBe(1);
    expect(path.resolve(path.dirname(file), String(specifier))).toBe(
      path.join(root, "content/posts/a.png")
    );
    expect(text).toContain(`["src"]:${binding}`);
  });

  it("keeps one in later processes after its collection is renamed by case only", async () => {
    const { builder, project } = await createBuilder({
      "content/posts/hello.md": `${HELLO}Hello body\n`,
      "tomekit.config.ts": valueAndTextModules.replace(
        "    posts: {",
        "    Posts: {"
      ),
    });

    await builder.load();
    await project.write({ "tomekit.config.ts": valueAndTextModules });

    async function build() {
      const next = new ContentBuilder({
        configPath: path.join(project.root, "tomekit.config.ts"),
        dev: false,
        rebuilds: true,
        root: project.root,
      });

      return await next.load();
    }

    await build();
    const latest = await build();

    const post = /\.tomekit\/modules\/posts\/hello\.[\da-f]+\.js/u.exec(
      latest.code()
    );

    await expect(
      readFile(path.join(project.root, String(post)), "utf-8")
    ).resolves.toContain('"<p>Hello body</p>"');
  });

  it("writes every one again after .tomekit is deleted while the builder runs", async () => {
    const { builder, changed, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "tomekit.config.ts": valueAndTextModules,
    });

    await builder.load();
    const before = await generatedModules(project.root);

    await rm(path.join(project.root, ".tomekit"), {
      force: true,
      recursive: true,
    });
    await project.write({ "content/posts/later.md": HELLO });
    changed("content/posts/later.md");
    await builder.load();

    await expect(generatedModules(project.root)).resolves.toStrictEqual(
      expect.arrayContaining(before)
    );
  });

  it("writes a missing or changed one again in a new process without rerunning its transform", async () => {
    const { root } = await createCachedProject({
      "content/posts/world.md": `${HELLO}World body\n`,
      "tomekit.config.ts": valueAndTextModules,
    });

    await buildInNewProcess(root);
    const before = await generatedModules(root);
    const [, hello, world] = before;
    const modules = path.join(root, ".tomekit", "modules");
    await rm(path.join(modules, String(hello)));
    await writeFile(path.join(modules, String(world)), "changed");

    const { transforms } = await buildInNewProcess(root);

    expect(transforms).toBe(0);
    await expect(generatedModules(root)).resolves.toStrictEqual(before);
    await expect(
      readFile(path.join(modules, String(world)), "utf-8")
    ).resolves.toContain('"<p>World body</p>"');
  });
});

async function createCachedProject(
  files: Record<string, string | Uint8Array> = {}
) {
  return await createProject({
    "content/posts/draft.md": "---\ntitle: Draft\ndraft: true\n---\n",
    "content/posts/hello.md": HELLO,
    // Its own, so editing it can't touch the repo's.
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "suffix.ts": 'export const suffix = "!";\n',
    "tomekit.config.ts": transforming,
    ...files,
  });
}

/** A build by a new builder, as a new process runs it, and how many transforms it ran. */
async function buildInNewProcess(root: string, { dev = false } = {}) {
  globalThis.tomekitTransforms = 0;

  const builder = new ContentBuilder({
    configPath: path.join(root, "tomekit.config.ts"),
    dev,
    rebuilds: false,
    root,
  });

  const { code, errors, images } = await builder.load();

  return {
    code: code(),
    errors,
    images,
    transforms: globalThis.tomekitTransforms,
  };
}

describe("the cache in .tomekit", () => {
  it("reruns no transform in a new process, and only an edited entry's", async () => {
    const { root, write } = await createCachedProject();

    const cold = await buildInNewProcess(root);
    const warm = await buildInNewProcess(root);

    expect(cold.transforms).toBe(2);
    expect(warm).toStrictEqual({ ...cold, transforms: 0 });

    await write({ "content/posts/hello.md": "---\ntitle: Hi\n---\n" });
    const edited = await buildInNewProcess(root);

    expect(edited.transforms).toBe(1);
    expect(edited.code).toContain('"Hi!"');
  });

  it("reruns in a new process only the transform that read an edited file", async () => {
    const { root, write } = await createCachedProject({
      "snippets/hello.ts": "one",
      "tomekit.config.ts": reading,
    });

    const cold = await buildInNewProcess(root);
    await write({ "snippets/hello.ts": "two!" });
    const edited = await buildInNewProcess(root);

    expect([cold.transforms, edited.transforms]).toStrictEqual([2, 1]);
    expect(edited.code).toContain('"two!"');
  });

  it("reruns no transform in another copy of the project that has its cache", async () => {
    const files = {
      "snippets/hello.ts": "one",
      "tomekit.config.ts": reading,
    };

    const { root } = await createCachedProject(files);
    const cold = await buildInNewProcess(root);

    const cache = ".tomekit/cache/build/posts.json";

    const copy = await createCachedProject({
      ...files,
      [cache]: await readFile(path.join(root, cache)),
    });

    await expect(buildInNewProcess(copy.root)).resolves.toStrictEqual({
      ...cold,
      transforms: 0,
    });
  });

  it("reruns in a new process only the transform whose image was replaced", async () => {
    const { root, write } = await createCachedProject({
      "content/posts/cover.png": png(1200, 630),
      "content/posts/hello.md": "---\ntitle: Hello\ncover: ./cover.png\n---\n",
      "tomekit.config.ts": imaging,
    });

    const cold = await buildInNewProcess(root);
    await write({ "content/posts/cover.png": png(640, 480) });
    const replaced = await buildInNewProcess(root);

    expect([cold.transforms, replaced.transforms]).toStrictEqual([2, 1]);
    expect(replaced.code).toContain('["height"]:480');
    expect(replaced.code).toContain('["width"]:640');
  });

  it.each(["tomekit.config.ts", "suffix.ts", "pnpm-lock.yaml"])(
    "reruns every transform after %s changes",
    async (file) => {
      const { root, write } = await createCachedProject();
      await buildInNewProcess(root);

      const source = await readFile(path.join(root, file), "utf-8");
      await write({ [file]: `${source}\n` });

      const rebuilt = await buildInNewProcess(root);

      expect(rebuilt.transforms).toBe(2);
    }
  );

  it("keeps no result of a config that was saved while it imported", async () => {
    const release = gate();

    const { builder, project } = await createBuilder({
      "content/posts/hello.md": HELLO,
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "tomekit.config.ts": titling("old"),
    });

    const loading = builder.load();
    await configStarted();
    // Not reported to the builder, as when the process ends before the watcher does.
    await project.write({ "tomekit.config.ts": titling("new") });
    release();
    await loading;

    const { code } = await buildInNewProcess(project.root);

    expect(code).toContain('"new"');
  }, 15_000);

  it("keeps dev results apart from build results", async () => {
    const { root } = await createCachedProject();

    await buildInNewProcess(root, { dev: true });

    const built = await buildInNewProcess(root);
    const rebuiltInDev = await buildInNewProcess(root, { dev: true });

    expect(built.transforms).toBe(2);
    expect(rebuiltInDev.transforms).toBe(0);
  });

  it("reruns no transform in a new process after a build with a syntax error in a `file()`", async () => {
    const authors = "- slug: ada\n  title: Ada\n- slug: alan\n  title: Alan\n";

    const { root, write } = await createCachedProject({
      "data/authors.yaml": authors,
      "tomekit.config.ts": transforming
        .replace('directory("content/posts")', 'file("data/authors.yaml")')
        .replace("directory }", "file }"),
    });

    const cold = await buildInNewProcess(root);
    await write({ "data/authors.yaml": `${authors}- slug: [\n` });
    await buildInNewProcess(root);
    await write({ "data/authors.yaml": authors });
    const fixed = await buildInNewProcess(root);

    expect(cold.transforms).toBe(2);
    expect(fixed).toStrictEqual({ ...cold, transforms: 0 });
  });

  it("builds as if there were no cache when its file is broken", async () => {
    const { root, write } = await createCachedProject();
    const cold = await buildInNewProcess(root);

    await write({ ".tomekit/cache/build/posts.json": "{ not json" });

    await expect(buildInNewProcess(root)).resolves.toStrictEqual({
      ...cold,
      transforms: 2,
    });
  });

  it("reruns a transform whose module file is gone", async () => {
    const { root } = await createCachedProject({
      "components/intro.js": "export default 1;\n",
      "tomekit.config.ts": `
import { z } from "zod";
import { defineConfig, directory, fileModule } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: () => ({ body: fileModule("components/intro.js") }),
    },
  },
});
`,
    });

    await buildInNewProcess(root);
    await rm(path.join(root, "components/intro.js"));

    const { errors } = await buildInNewProcess(root);

    expect(errors.map((error) => error.message)).toContain(
      'content/posts/hello.md: fileModule("components/intro.js") points at a file that does not exist. Pass a path relative to the project root, eg `file.path`.'
    );
  });
});

const rendering = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.object({ title: z.string() }),
      transform: ({ body, metadata }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return { body: \`<p class="a">\${body}</p>\`, metadata: { ...metadata, date: new Date(0) } };
      },
    },
  },
});
`;

function devBuilder(root: string) {
  const builder = new ContentBuilder({
    configPath: path.join(root, "tomekit.config.ts"),
    dev: true,
    rebuilds: true,
    root,
  });

  return {
    close() {
      builder.close();
    },
    async load(changed?: string) {
      globalThis.tomekitTransforms = 0;

      if (changed !== undefined) {
        builder.changed(path.join(root, changed));
      }

      const { code } = await builder.load();

      return { code: code(), transforms: globalThis.tomekitTransforms };
    },
  };
}

async function bodiesFiles(root: string) {
  const folder = path.join(root, ".tomekit/cache/dev");
  const names = await readdir(folder, { recursive: true });

  return names
    .filter((name) => name.endsWith(".txt"))
    .map((name) => path.join(folder, name));
}

async function createRendered() {
  return await createCachedProject({
    "content/posts/draft.md": "---\ntitle: Draft\n---\n'Draft' \\ é 👋\n",
    "content/posts/hello.md": `${HELLO}Hello\n`,
    "tomekit.config.ts": rendering,
  });
}

describe("the bodies a dev server keeps on disk", () => {
  it("serve again after a restart, which reruns no transform and leaves content.js alone", async () => {
    const { root } = await createRendered();
    const content = path.join(root, ".tomekit/content.js");

    const cold = await devBuilder(root).load();
    const before = await stat(content);
    const warm = await devBuilder(root).load();
    const after = await stat(content);

    expect(cold.transforms).toBe(2);
    expect(warm).toStrictEqual({ ...cold, transforms: 0 });
    await expect(readFile(content, "utf-8")).resolves.toBe(cold.code);
    expect(after.ino).toBe(before.ino);
  });

  it("give the module a build gives", async () => {
    const { root } = await createRendered();

    const dev = await devBuilder(root).load();
    const built = await buildInNewProcess(root);

    expect(dev.code).toBe(built.code);
  });

  it.each<[string, (file: string, bytes: Buffer) => Promise<void>]>([
    [
      "cut short",
      async (file, bytes) => {
        await writeFile(file, bytes.subarray(0, -1));
      },
    ],
    [
      "changed",
      async (file, bytes) => {
        await writeFile(file, Buffer.from(bytes).fill("x", 0, 1));
      },
    ],
    [
      "deleted",
      async (file) => {
        await rm(file);
        // As in a new process, which has no file open.
        globalThis.tomekitOpenBodies = undefined;
      },
    ],
  ])("are built again when their file was %s", async (_, damage) => {
    const { root } = await createRendered();
    const cold = await devBuilder(root).load();
    const [file = ""] = await bodiesFiles(root);
    await damage(file, await readFile(file));

    await expect(devBuilder(root).load()).resolves.toStrictEqual(cold);
  });

  it("stay apart when two dev servers run in one project", async () => {
    const { root, write } = await createRendered();
    const first = devBuilder(root);
    const second = devBuilder(root);
    await Promise.all([first.load(), second.load()]);

    const file = "content/posts/hello.md";
    await write({ [file]: `${HELLO}First\n` });
    const edited = await first.load(file);
    await write({ [file]: `${HELLO}Second\n` });
    const last = await second.load(file);
    const caughtUp = await first.load(file);
    const restarted = await devBuilder(root).load();

    expect(edited.code).toContain("First");
    expect(last.code).toContain("Second");
    expect(caughtUp.code).toBe(last.code);
    expect(restarted).toStrictEqual({ ...last, transforms: 0 });
  });

  it("take a bounded amount of disk however often content changes, also after .tomekit is deleted", async () => {
    const { root, write } = await createRendered();
    const builder = devBuilder(root);
    const file = "content/posts/hello.md";
    const text = "text ".repeat(60_000);
    const first = await builder.load();

    for (let edit = 1; edit <= 40; edit += 1) {
      // oxlint-disable-next-line no-await-in-loop -- One edit after the other.
      await write({ [file]: `${HELLO}${edit} ${text}\n` });
      // oxlint-disable-next-line no-await-in-loop -- One edit after the other.
      await builder.load(file);
    }

    const files = await bodiesFiles(root);

    const stats = await Promise.all(
      files.map(async (name) => await stat(name))
    );

    await rm(path.join(root, ".tomekit"), { recursive: true });
    await write({ [file]: `${HELLO}Hello\n` });
    const last = await builder.load(file);
    const restarted = await devBuilder(root).load();

    // Forty bodies of 300 KB would take 12 MB.
    expect(stats.reduce((sum, { size }) => sum + size, 0)).toBeLessThan(5e6);
    expect(last.code).toBe(first.code);
    expect(restarted).toStrictEqual({ ...first, transforms: 0 });
  });

  it("serve again after another dev server closed and only one collection was edited", async () => {
    const { root, write } = await createRendered();
    await write({
      "content/pages/about.md": `${HELLO}About\n`,
      "tomekit.config.ts": rendering.replace(
        "collections: {",
        `collections: {
    pages: {
      loader: directory("content/pages"),
      schema: z.object({ title: z.string() }),
      transform: ({ body }) => {
        globalThis.tomekitTransforms = (globalThis.tomekitTransforms ?? 0) + 1;

        return { body };
      },
    },`
      ),
    });
    const running = devBuilder(root);
    const other = devBuilder(root);
    await running.load();
    await other.load();
    other.close();

    const file = "content/posts/hello.md";
    await write({ [file]: `${HELLO}Edited\n` });
    const edited = await running.load(file);
    // A new process has no file open.
    globalThis.tomekitOpenBodies?.files.clear();
    const restarted = await devBuilder(root).load();

    expect(restarted).toStrictEqual({ ...edited, transforms: 0 });
  });

  it("are deleted once the dev server that wrote them has closed and another has started", async () => {
    const { root } = await createRendered();
    const closed = devBuilder(root);
    await closed.load();
    const before = await bodiesFiles(root);
    closed.close();

    await devBuilder(root).load();
    const after = await bodiesFiles(root);

    expect(after).toHaveLength(1);
    expect(after).not.toStrictEqual(before);
  });
});
