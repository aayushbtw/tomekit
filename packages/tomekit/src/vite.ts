import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { isRunnableDevEnvironment } from "vite";
import type {
  DevEnvironment,
  Environment,
  ErrorPayload,
  Logger,
  Plugin,
  ViteDevServer,
} from "vite";

import { ContentBuilder, MODULE_ID, MODULES_ID } from "./builder";
import type { Build } from "./builder";
import type { TomekitApi } from "./cached";
import { writeDevDocuments } from "./dev-documents";
import { BrokenContentError, PluginNotReadyError } from "./errors";
import type { ContentError } from "./errors";
import { contentModule, OUTPUT } from "./generate";
import { contains, FileWatcher } from "./watcher";

const RESOLVED_ID = `\0${MODULE_ID}`;

function runsInNode(environment: Environment): boolean {
  return (
    isRunnableDevEnvironment(environment) &&
    // `@cloudflare/vitest-pool-workers` runs this environment's code in workerd, which can't read the disk.
    environment.getTopLevelConfig().ssr.target !== "webworker"
  );
}

function invalidate(dev: ViteDevServer): DevEnvironment[] {
  return Object.values(dev.environments).filter((environment) => {
    const modules = [...environment.moduleGraph.idToModuleMap].flatMap(
      ([id, module]) => (id.startsWith(RESOLVED_ID) ? [module] : [])
    );

    for (const module of modules) {
      environment.moduleGraph.invalidateModule(module);
    }

    return modules.length > 0;
  });
}

/** The part of Vitest's `VitestPluginContext` used here, so `vitest` isn't a dependency. Older versions have no `defineCacheKeyGenerator`. */
interface VitestContext {
  defineCacheKeyGenerator?: (
    generator: (module: { id: string }) => false | undefined
  ) => void;
}

/** Options for the {@link tomekit} Vite plugin. */
interface TomekitOptions {
  /**
   * Path to the config file, relative to `root`.
   *
   * @default "tomekit.config.ts"
   */
  config?: "tomekit.config.ts" | (string & Record<never, never>);
  /**
   * The folder that holds the config, the content and `.tomekit`, relative to the Vite root.
   *
   * @default the Vite root
   *
   * @example
   * ```ts
   * // nuxt.config.ts, where Nuxt sets the Vite root to `app/`
   * import { tomekit } from "tomekit/vite";
   *
   * export default defineNuxtConfig({ vite: { plugins: [tomekit({ root: ".." })] } });
   * ```
   */
  root?: string;
}

/**
 * The Vite plugin that loads your collections and serves them as
 * `tomekit/content`.
 *
 * @remarks
 * Content is validated at build time, so a broken file fails `vite build`; in
 * dev it is reported and left out.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { tomekit } from "tomekit/vite";
 *
 * export default defineConfig({ plugins: [tomekit()] });
 * ```
 */
function tomekit({
  config = "tomekit.config.ts",
  root: rootOption = ".",
}: TomekitOptions = {}): Plugin {
  // Hook context lives in closure variables, the usual plugin shape. Content state belongs in ContentBuilder.
  let builder: ContentBuilder | undefined;
  let logger: Logger | undefined;
  let root = process.cwd();
  let server: ViteDevServer | undefined;
  // Content is watched with `fs.watch`, not Vite's watcher, whose fsevents stream reports changes on macOS about 100 ms late.
  let watcher: FileWatcher | undefined;
  // One plugin instance can serve several dev servers, eg Nuxt's client and SSR ones, or the old and new one during a restart.
  const closers = new WeakMap<object, () => void>();
  // Not shared, since another instance's config or mode can give other documents.
  const instance = `${process.pid}-${randomUUID()}`;
  // Each build is reported once, however many modules or environments await it.
  const reported = new WeakSet<Build>();
  let latest: Build | undefined;
  let servedBodies: string | undefined;

  function errorPayload(
    errors: readonly ContentError[]
  ): ErrorPayload | undefined {
    const [first] = errors;

    if (first === undefined) {
      return undefined;
    }

    // An entry without a file points at the config, which defines its loader.
    const file = path.resolve(root, first.file ?? config);

    return {
      err: {
        id: file,
        loc: {
          column: first.column ?? 1,
          file,
          line: first.line ?? 1,
        },
        message: new BrokenContentError(errors).message,
        plugin: "tomekit",
        stack: "",
      },
      type: "error",
    };
  }

  function report(build: Build) {
    for (const warning of build.warnings) {
      logger?.warn(`[tomekit] ${warning}`);
    }

    if (build.typesWritten) {
      logger?.info(`[tomekit] wrote types to ${OUTPUT}`);
    }

    if (build.profile !== undefined) {
      logger?.info(`[tomekit] ${build.profile.summary()}`);
    }

    const payload = errorPayload(build.errors);

    if (server === undefined || payload === undefined) {
      return;
    }

    logger?.error(`[tomekit] ${payload.err.message}`);
    server.environments.client.hot.send(payload);
  }

  async function load(): Promise<Build> {
    if (builder === undefined) {
      throw new PluginNotReadyError();
    }

    const build = await builder.load();
    latest = build;

    if (!reported.has(build)) {
      reported.add(build);
      report(build);
    }

    // A build stops on broken content; dev leaves those files out so the rest keeps working.
    if (server === undefined && build.errors.length > 0) {
      throw new BrokenContentError(build.errors);
    }

    return build;
  }

  /** Builds now in dev, so types and errors don't wait for a page to load. */
  async function rebuild(): Promise<void> {
    try {
      await load();
    } catch (error) {
      latest = undefined;
      const message = error instanceof Error ? error.message : String(error);
      logger?.error(`[tomekit] ${message}`, {
        error: error instanceof Error ? error : undefined,
        timestamp: true,
      });
    }
  }

  async function reload(dev: ViteDevServer) {
    const previous = latest;

    const importers = invalidate(dev);

    await rebuild();

    // Vite's error overlay stays until a reload or a hot update.
    const fixed =
      (previous?.errors.length ?? 0) > 0 && latest?.errors.length === 0;

    // Reloads only once the build is done and only if it changed the module, so an
    // edit to a module body, eg MDX, is left to the bundler's HMR. A failed build
    // still reloads, so the page shows the error.
    if (
      latest !== undefined &&
      isDeepStrictEqual(latest.collections, previous?.collections) &&
      !fixed
    ) {
      return;
    }

    // The browser too, even when only server code imports the content: the page it shows was rendered from it.
    for (const environment of new Set([
      ...importers,
      dev.environments.client,
    ])) {
      environment.hot.send({ type: "full-reload" });
    }
  }

  function documentsFolder(): string {
    return path.join(root, OUTPUT, "dev", instance);
  }

  const api: TomekitApi = {
    root: (viteRoot) => path.resolve(viteRoot, rootOption),
  };

  return {
    api,

    // Loads content up front, so types exist and errors show before anything imports it.
    async buildStart() {
      if (server !== undefined) {
        await rebuild();

        return;
      }

      try {
        await load();
      } finally {
        // For `vite build --watch`. The `load` hook never runs when the first build fails.
        for (const file of builder?.watchFiles ?? []) {
          this.addWatchFile(file);
        }
      }
    },

    // Called when a dev server closes, too.
    closeBundle() {
      closers.get(this.environment)?.();
    },

    // Pre-bundling would cache tomekit's runtime by version, so a linked or
    // locally built tomekit could keep serving stale code, and the plugin's
    // own module must never be bundled from its stub.
    configEnvironment() {
      return {
        optimizeDeps: { exclude: ["tomekit", MODULE_ID, MODULES_ID] },
        // Dev SSR hands an installed package's imports to Node without asking plugins, so Node would load the stub.
        // Vite matches `noExternal` by package name, so this can't name only `tomekit/content`.
        resolve: { noExternal: ["tomekit"] },
      };
    },

    configResolved(resolved) {
      ({ logger } = resolved);
      root = api.root(resolved.root);
      builder = new ContentBuilder({
        configPath: path.resolve(root, config),
        dev: resolved.command === "serve",
        onWatch: (targets, { loading }) => {
          watcher?.watch(targets, { loading });
        },
        rebuilds: resolved.command === "serve" || resolved.build.watch !== null,
        root,
      });
    },

    // Frameworks such as TanStack Start and SolidStart don't copy assets that only server code imports.
    async generateBundle() {
      if (this.environment.config.consumer !== "client") {
        return;
      }

      const { images } = await load();

      await Promise.all(
        images.map(async (image) => {
          this.emitFile({
            name: path.basename(image),
            originalFileName: image,
            source: await readFile(path.join(root, image)),
            type: "asset",
          });
        })
      );
    },

    configureServer(dev) {
      server = dev;
      const serverBuilder = builder;

      const serverWatcher = new FileWatcher(
        async () => {
          await reload(dev);
        },
        (file) => builder?.changed(file) === true
      );

      watcher = serverWatcher;
      closers.set(dev.environments.client, () => {
        serverWatcher.close();
        serverBuilder?.close();
      });
      // After someone deletes `.tomekit`, so the next import writes the documents again.
      dev.watcher.on("unlink", (file) => {
        // Not the temporary file each write renames away.
        if (
          (path.dirname(file) === documentsFolder() &&
            path.extname(file) === ".json") ||
          file === servedBodies
        ) {
          invalidate(dev);
        }
      });
      const output = path.join(root, OUTPUT);

      // Not `dev/` below it, since on macOS a watched folder's files aren't reported when its parent is deleted.
      if (!contains(dev.config.root, output)) {
        dev.watcher.add(output);
        // Except on macOS, deleting a watched folder ends its watch.
        dev.watcher.on("unlinkDir", (folder) => {
          if (folder === output) {
            dev.watcher.add(output);
          }
        });
      }

      dev.environments.client.hot.on("vite:client:connect", (_data, client) => {
        const payload = errorPayload(latest?.errors ?? []);

        if (payload !== undefined) {
          client.send(payload);
        }
      });
    },

    // Vitest keeps a module's code by its id until a file changes, so it would miss content edits and `invalidate`.
    configureVitest({ defineCacheKeyGenerator }: VitestContext) {
      defineCacheKeyGenerator?.(({ id }) =>
        id === RESOLVED_ID ? false : undefined
      );
    },

    // Ahead of Vite's own resolver, which would otherwise find the stub that
    // `tomekit/content` ships for use without the plugin.
    enforce: "pre",

    async load(id) {
      if (id !== RESOLVED_ID) {
        return null;
      }

      if (this.environment.name === "client") {
        logger?.warn(
          `[tomekit] ${MODULE_ID} was imported in the browser bundle, so its documents ship to the client. Import it from server code only.`
        );
      }

      const build = await load();

      let code: string;

      if (build.collections !== undefined && runsInNode(this.environment)) {
        servedBodies = build.bodiesFile();

        code = contentModule(
          build.collections,
          writeDevDocuments(documentsFolder(), build.collections, servedBodies)
        );
      } else {
        code = build.code();
      }

      // No source map: generated data maps to nothing, and Vite would otherwise inline one as big as the module.
      return { code, map: { mappings: "" } };
    },

    name: "tomekit",

    watchChange(id) {
      if (server === undefined) {
        builder?.changed(id);
      }
    },

    // `tomekit/content-modules` is the generated file itself, so its imports of
    // content files resolve relative to it, and Vite watches it like any file.
    async resolveId(id, importer) {
      if (id === MODULE_ID) {
        return RESOLVED_ID;
      }

      // Image imports in `tomekit/content` are written relative to `.tomekit/content.js`, which it serves.
      if (importer === RESOLVED_ID && id.startsWith(".")) {
        return path.resolve(root, OUTPUT, id);
      }

      if (id !== MODULES_ID) {
        return undefined;
      }

      await load();

      return path.join(root, OUTPUT, "content-modules.js");
    },
  };
}

export { tomekit, type TomekitOptions };

export { cached } from "./cached";
