import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { runnerImport } from "vite";

import { BodyStore } from "./body-store";
import { cacheKey, codeKey, readCache, writeCache } from "./cache";
import { loadCollection } from "./collection";
import type {
  BuiltDocument,
  CollectionResult,
  EntryCache,
  FileHashes,
  WatchGroup,
} from "./collection";
import { configIssues } from "./config";
import { removeFolders } from "./dev-documents";
import { GLOB_ESCAPE, isReplayable } from "./directory";
import { moduleKey } from "./document";
import {
  ConfigLoadError,
  InvalidConfigError,
  MissingDefaultExportError,
} from "./errors";
import type { ContentError } from "./errors";
import {
  contentModule,
  contentPieces,
  GENERATED_MODULES,
  imagesOf,
  OUTPUT,
  writeChanged,
  writeContent,
  writeModules,
  writeTypes,
} from "./generate";
import type { ModuleCollection } from "./generate";
import type { Config } from "./index";
import { isProfiling, Profile } from "./profile";
import { checkReferences } from "./reference";
import {
  clearSnapshot,
  EnvReads,
  readSnapshot,
  snapshotInputs,
  snapshotKey,
  writeSnapshot,
} from "./snapshot";
import type { Input } from "./snapshot";
import type { StoredBody } from "./stored-body";
import { checkUnique } from "./unique";
import { isPlainObject } from "./value";
import { contains } from "./watcher";

const MODULE_ID = "tomekit/content";

const MODULES_ID = "tomekit/content-modules";

const OUTPUTS = [
  "content.d.ts",
  "content.js",
  "content-modules.d.ts",
  "content-modules.js",
];

/** The generated module and what happened while building it. */
interface Build {
  /** The file that holds the bodies missing from `collections`, written again if it's gone. */
  bodiesFile: () => string | undefined;
  /** JavaScript for the `tomekit/content` module, generated on every call when the builder rebuilds. */
  code: () => string;
  /** `undefined` for a replayed build. */
  collections: readonly ModuleCollection[] | undefined;
  /** Broken files, left out of `code`. */
  errors: ContentError[];
  /** Every image `code` imports, relative to the root, sorted. */
  images: readonly string[];
  /** Where this build's time went, when `TOMEKIT_PROFILE` is set. */
  profile: Profile | undefined;
  /** Whether this build rewrote the types. */
  typesWritten: boolean;
  warnings: string[];
}

interface ImportedConfig {
  config: Config;
  dependencies: string[];
  /** What cached results depend on besides their entries, from `cacheKey`. `undefined` without a lockfile, or when a file changed since the import read it. */
  key: string | undefined;
}

/** The snapshot a build records once it's done, when its builder doesn't rebuild. */
interface SnapshotStart {
  cleared: Promise<boolean>;
  /** A copy of `process.env` as the build started, before Vite sets `NODE_ENV`. */
  env: NodeJS.ProcessEnv;
  key: string;
  marker: string;
}

/** A file, or a folder watched with everything under it. */
interface WatchTarget {
  /** Whether a pattern watched below `path` can name a dot file or folder. */
  dotNames: boolean;
  /** Absolute globs of what no collection watching `path` loads. */
  ignore: readonly string[];
  path: string;
}

interface BuilderOptions {
  /** Absolute path of the config file. */
  configPath: string;
  /** Whether content rebuilds on change for development, in the Vite dev server or `tomekit watch`. Passed to loaders and transforms. */
  dev: boolean;
  /** Whether to build without replaying the snapshot or reading cached transform results, while still writing both for the next build. */
  force?: boolean;
  /** `loading` while a build runs, when `targets` lacks the files transforms read, and can be only what one `watch` call added. */
  onWatch?: (targets: WatchTarget[], options: { loading: boolean }) => void;
  /** Whether this builder builds more than once, in dev, `vite build --watch` or `tomekit watch`, so caching entries in memory pays off without a cache on disk. One that doesn't replays the last build's snapshot when nothing changed. */
  rebuilds: boolean;
  root: string;
}

/** `(` for extglobs, eg `@(a|b)`. */
const GLOB_CHARACTER = /[*?[{(]/u;

/** The part of a glob pattern before its first wildcard, eg `content/posts` for `content/posts/**\/*.md`. */
function globBase(pattern: string): string {
  const segments = pattern.split(path.sep);

  const wildcard = segments.findIndex((segment) =>
    GLOB_CHARACTER.test(segment.replaceAll(GLOB_ESCAPE, ""))
  );

  return (wildcard === -1 ? segments : segments.slice(0, wildcard))
    .join(path.sep)
    .replaceAll(GLOB_ESCAPE, "$<character>$<brace>$<bang>");
}

/** A `.` that may be the first character of a name. Also true for some that can't be, eg `{a,b}.md`, since the builder checks each changed file anyway. */
const DOT_NAME = /(?<![\w*?\]-])\./u;

function addTarget(
  targets: Map<string, WatchTarget>,
  file: string,
  exclude: readonly string[],
  dotNames = false
): WatchTarget {
  const previous = targets.get(file);
  const shared = previous?.ignore;

  const target = {
    dotNames: dotNames || previous?.dotNames === true,
    // A path is skipped only when every collection watching the folder leaves it out.
    ignore:
      shared === undefined
        ? exclude
        : shared.filter((pattern) => exclude.includes(pattern)),
    path: file,
  };

  targets.set(file, target);

  return target;
}

function addPattern(
  targets: Map<string, WatchTarget>,
  pattern: string,
  exclude: readonly string[]
): WatchTarget {
  const base = globBase(pattern);
  const below = pattern.split(path.sep).slice(base.split(path.sep).length);

  return addTarget(
    targets,
    base,
    exclude,
    below.some((segment) => DOT_NAME.test(segment))
  );
}

function isGlobBaseOrAbove(folder: string, pattern: string): boolean {
  return contains(folder, globBase(pattern));
}

function matches(file: string, { exclude, include }: WatchGroup): boolean {
  return (
    (include.some((pattern) => path.matchesGlob(file, pattern)) &&
      !exclude.some((pattern) => path.matchesGlob(file, pattern))) ||
    include.some((pattern) => isGlobBaseOrAbove(file, pattern))
  );
}

/** `package.json` in every folder from the config's up to the root, whose `type`, `imports` and `name` decide how the config's imports resolve. */
function packageFiles(configPath: string, root: string): string[] {
  const folder = path.dirname(configPath);
  const file = path.join(folder, "package.json");

  return folder === root || folder === path.dirname(folder)
    ? [file]
    : [file, ...packageFiles(folder, root)];
}

async function isDirectory(folder: string): Promise<boolean> {
  try {
    const stats = await stat(folder);

    return stats.isDirectory();
  } catch {
    return false;
  }
}

async function hasContents(file: string, contents: Buffer): Promise<boolean> {
  try {
    return contents.equals(await readFile(file));
  } catch {
    return false;
  }
}

async function generatedModuleFiles(root: string): Promise<Set<string>> {
  try {
    const entries = await readdir(path.join(root, GENERATED_MODULES), {
      recursive: true,
      withFileTypes: true,
    });

    return new Set(
      entries.flatMap((entry) =>
        entry.isFile()
          ? [moduleKey(root, path.join(entry.parentPath, entry.name))]
          : []
      )
    );
  } catch {
    return new Set();
  }
}

function storedBodies(
  loaded: readonly { cache?: EntryCache; documents: BuiltDocument[] }[]
): Set<StoredBody> {
  const documents = loaded.flatMap(({ cache, documents: built }) => [
    ...built,
    // Also holds those a broken reference leaves out, which a fix brings back.
    ...[...(cache?.values() ?? [])].map(({ document }) => document),
  ]);

  return new Set(
    documents.flatMap((document) =>
      "serialized" in document &&
      "json" in document.serialized &&
      document.serialized.body !== undefined
        ? [document.serialized.body]
        : []
    )
  );
}

type CheckedCollection = Pick<
  CollectionResult,
  "broken" | "documents" | "skipped"
> & { name: string };

function leaveOut<TCollection extends CheckedCollection>(
  collection: TCollection,
  leftOut: ReadonlyMap<string, ReadonlySet<string>>
): TCollection {
  const slugs = leftOut.get(collection.name);

  if (slugs === undefined || slugs.size === 0) {
    return collection;
  }

  return {
    ...collection,
    broken: new Set([...collection.broken, ...slugs]),
    documents: collection.documents.filter(
      (document) => !slugs.has(document.slug)
    ),
  };
}

/**
 * Unique runs first, so a reference to a document it leaves out fails too.
 * Every build, not cached: a change in one document can break or fix another,
 * even in another collection.
 */
function checkDocuments<TCollection extends CheckedCollection>(
  loaded: readonly TCollection[],
  config: Config,
  profile: Profile | undefined
) {
  const unique = checkUnique(loaded, config.unique ?? {});
  const kept = loaded.map((collection) => leaveOut(collection, unique.leftOut));
  profile?.lap("unique");
  const references = checkReferences(kept, config.references ?? {});

  return {
    collections: kept.map((collection) =>
      leaveOut(collection, references.leftOut)
    ),
    errors: [...unique.errors, ...references.errors],
  };
}

function isConfig(value: unknown): value is Config {
  return (
    isPlainObject(value) &&
    "collections" in value &&
    isPlainObject(value.collections)
  );
}

/**
 * Owns everything that outlives one build: the imported config, each
 * collection's last result and entry cache, and the build in progress. Knows
 * nothing about how errors are shown.
 */
class ContentBuilder {
  readonly #options: BuilderOptions;
  #config: Promise<ImportedConfig> | undefined;
  // Filled as the import reads each file and kept when it fails, so fixing a dependency of the config still reloads.
  #dependencies: string[] = [];
  // Once per builder: a process never reloads an installed package, so the code it runs stays the one this key describes.
  #codeKey: Promise<string | undefined> | undefined;
  /** Each collection's cache, read from disk once per key. */
  readonly #caches = new Map<string, Promise<EntryCache>>();
  readonly #savedBodies = new Map<string, string | undefined>();
  readonly #store: BodyStore | undefined;
  /** Each collection's last result, reused until a file it watches or the config changes. */
  readonly #results = new Map<string, CollectionResult>();
  /** Each collection's `watch` calls from its last `load`. */
  readonly #watched = new Map<string, readonly WatchGroup[]>();
  /** `watch` calls from loads still running, so a change during a slow `load` still reruns it. */
  readonly #pending = new Map<string, WatchGroup[]>();
  readonly #readFiles = new Map<string, ReadonlySet<string>>();
  /** By path: the last full list given to `onWatch`, and what each `watch` call added since. */
  #targets = new Map<string, WatchTarget>();
  /** Bumped on every change, so a build that started before it doesn't keep stale results. */
  #version = 0;
  #build: Promise<Build> | undefined;
  #generatedModules: Set<string> | undefined;
  /** The text this builder wrote to each generated module, so an unchanged one isn't read again. */
  readonly #writtenModules = new Map<string, string>();
  #writtenContent: readonly ModuleCollection[] | undefined;
  #checkedTsconfig = false;
  // Read once, so every adapter gets the same answer from the same variable.
  readonly #profiling = isProfiling();
  // One for the builder's life, so a retried build still counts what the config import read.
  readonly #envReads = new EnvReads();

  constructor(options: BuilderOptions) {
    this.#options = options;
    const { dev, rebuilds } = options;

    if (dev && rebuilds) {
      this.#store = new BodyStore(
        path.join(this.#cacheFolder(), `${process.pid}-${randomUUID()}`)
      );
    }
  }

  close(): void {
    this.#store?.close();
  }

  /** Files and folders whose changes `changed` looks for, for `vite build --watch`. */
  get watchFiles(): string[] {
    return this.watchTargets.map((target) => target.path);
  }

  /** `watchFiles`, each with what lets a watcher skip files that no collection watching it loads. */
  get watchTargets(): WatchTarget[] {
    return this.#targetsWith(
      [...this.#readFiles.values()].flatMap((files) => [...files])
    );
  }

  #targetsWith(readFiles: readonly string[]): WatchTarget[] {
    const { configPath } = this.#options;
    const targets = new Map<string, WatchTarget>();

    for (const file of [configPath, ...this.#dependencies]) {
      addTarget(targets, file, []);
    }

    for (const { exclude, include } of [
      ...this.#watched.values(),
      ...this.#pending.values(),
    ].flat()) {
      for (const pattern of include) {
        addPattern(targets, pattern, exclude);
      }
    }

    for (const file of readFiles) {
      addTarget(targets, file, []);
    }

    return [...targets.values()];
  }

  async load(): Promise<Build> {
    this.#notifyWatch({ loading: true });

    try {
      return await this.#currentBuild();
    } finally {
      this.#notifyWatch({ loading: false });
    }
  }

  /**
   * Drops what a changed file invalidates: everything for the config or its
   * dependencies, otherwise the collections that watch it or whose transforms
   * read it. Returns whether anything was dropped.
   */
  changed(file: string): boolean {
    const { configPath } = this.#options;

    if (file === configPath || this.#dependencies.includes(file)) {
      this.#config = undefined;
      this.#caches.clear();
      this.#results.clear();
    } else {
      const names = [
        ...[...this.#watched, ...this.#pending].flatMap(([name, groups]) =>
          groups.some((group) => matches(file, group)) ? [name] : []
        ),
        ...[...this.#readFiles].flatMap(([name, readFiles]) =>
          readFiles.has(file) ? [name] : []
        ),
      ];

      if (names.length === 0) {
        return false;
      }

      for (const name of names) {
        this.#results.delete(name);
      }
    }

    this.#version += 1;
    this.#build = undefined;

    return true;
  }

  async #currentBuild(): Promise<Build> {
    this.#build ??= this.#replayOrRun();
    const build = this.#build;
    let result: Build;

    try {
      result = await build;
    } catch (error) {
      if (this.#build !== build) {
        return await this.#currentBuild();
      }

      this.#build = undefined;

      throw error;
    }

    return this.#build === build ? result : await this.#currentBuild();
  }

  #notifyWatch({ loading }: { loading: boolean }) {
    // Until the build ends, the files read are the last build's, so one deleted since would open a watcher that soon closes.
    const targets = loading ? this.#targetsWith([]) : this.watchTargets;
    this.#targets = new Map(targets.map((target) => [target.path, target]));
    this.#options.onWatch?.(targets, { loading });
  }

  /** Only what one `watch` call added, since a loader can make one for each of thousands of files. */
  #notifyWatchCall({ exclude, include }: WatchGroup) {
    const targets = include.map((pattern) =>
      addPattern(this.#targets, pattern, exclude)
    );

    this.#options.onWatch?.(targets, { loading: true });
  }

  async #importConfig(): Promise<ImportedConfig> {
    const { configPath, rebuilds, root } = this.#options;
    // Needs no config, so it runs while the config imports.
    this.#codeKey ??= codeKey(root);
    const name = path.relative(root, configPath);
    const envReads = this.#envReads;
    const sources = new Map<string, Buffer>();
    let result: Awaited<ReturnType<typeof runnerImport<{ default?: unknown }>>>;

    try {
      result = await runnerImport<{ default?: unknown }>(configPath, {
        configFile: false,
        logLevel: "error",
        plugins: [
          {
            // After Vite's `loadEnv`, which reads every variable.
            configResolved() {
              if (!rebuilds) {
                envReads.start();
              }
            },
            enforce: "pre",
            // Runs before Vite reads the file, so contents that still match after the import are what it imported.
            load: async (id) => {
              const [file = id] = id.split("?");

              if (path.isAbsolute(file)) {
                this.#addDependency(path.resolve(file));

                try {
                  sources.set(file, await readFile(file));
                } catch {
                  // Left to Vite, whose error names the file that imports it.
                }
              }
            },
            name: "tomekit:config-files",
          },
        ],
        root,
      });
    } catch (error) {
      throw new ConfigLoadError(name, error);
    }

    const config = result.module.default;

    if (!isConfig(config)) {
      throw new MissingDefaultExportError(name);
    }

    const dependencies = result.dependencies.map((file) =>
      path.resolve(root, file)
    );

    const code = await this.#codeKey;

    const key =
      code === undefined
        ? undefined
        : await cacheKey(code, root, [configPath, ...dependencies]);

    const unchanged = await Promise.all(
      [...sources].map(
        async ([file, contents]) => await hasContents(file, contents)
      )
    );

    return {
      config,
      dependencies,
      key: unchanged.every(Boolean) ? key : undefined,
    };
  }

  #addDependency(file: string) {
    if (!this.#dependencies.includes(file)) {
      this.#dependencies = [...this.#dependencies, file];
      this.#notifyWatch({ loading: true });
    }
  }

  async #replayOrRun(): Promise<Build> {
    const { configPath, force = false, rebuilds, root } = this.#options;
    const profile = this.#profiling ? new Profile() : undefined;
    const key = rebuilds ? undefined : snapshotKey(root, configPath);
    const replayed = key === undefined || force ? undefined : this.#replay(key);
    let snapshot: SnapshotStart | undefined;

    if (key !== undefined && replayed === undefined) {
      const marker = randomUUID();

      snapshot = {
        cleared: clearSnapshot(this.#snapshotFile(), marker),
        env: { ...process.env },
        key,
        marker,
      };
    }

    profile?.lap("snapshot");

    if (replayed !== undefined) {
      profile?.end(replayed.documents);

      return { ...replayed.build, profile };
    }

    // Already imported, eg on a retried build, so no `configResolved` starts it.
    if (snapshot !== undefined && this.#config !== undefined) {
      this.#envReads.start();
    }

    try {
      return await this.#run(profile, snapshot);
    } finally {
      this.#envReads.stop();
    }
  }

  async #run(
    profile: Profile | undefined,
    snapshot: SnapshotStart | undefined
  ): Promise<Build> {
    const { configPath, dev, rebuilds, root } = this.#options;
    const version = this.#version;
    this.#config ??= this.#importConfig();
    const imported = this.#config;
    let ready: ImportedConfig;

    try {
      ready = await imported;
    } catch (error) {
      if (this.#config === imported) {
        this.#config = undefined;
      }

      throw error;
    }

    // Stops here, so the build after the change shares no cache with the config it replaced.
    if (this.#version !== version) {
      return await this.#currentBuild();
    }

    const { config, dependencies, key } = ready;
    this.#dependencies = dependencies;
    this.#notifyWatch({ loading: true });
    const issues = configIssues(config);

    if (issues.length > 0) {
      throw new InvalidConfigError(path.relative(root, configPath), issues);
    }

    profile?.lap("config");

    const hashes: FileHashes = new Map();

    const loaded = await Promise.all(
      Object.entries(config.collections).map(async ([name, collection]) => {
        // Without a transform, the cache would only skip validating and serializing, which cost less than reading and writing it.
        const saved = collection.transform === undefined ? undefined : key;
        const cache = await this.#cacheOf(name, saved);
        const reused = this.#results.get(name);
        const watched: WatchGroup[] = [];
        const readFiles = new Set<string>();

        if (reused === undefined) {
          this.#pending.set(name, watched);
          this.#readFiles.set(name, readFiles);
        }

        const result =
          reused ??
          (await loadCollection(name, collection, root, {
            cache,
            dev,
            hashes,
            onWatch: (group) => {
              // A load that a newer one replaced can still be running.
              if (
                this.#pending.get(name) === watched ||
                this.#watched.get(name) === watched
              ) {
                this.#notifyWatchCall(group);
              }
            },
            profile,
            readFiles,
            rebuilds,
            store: this.#store,
            watched,
          }));

        if (this.#pending.get(name) === watched) {
          this.#pending.delete(name);
        }

        if (this.#version === version) {
          this.#results.set(name, result);
          const previous = this.#watched.get(name);

          // Kept after a failed load, so fixing what broke it still reruns `load`.
          if (reused === undefined) {
            this.#watched.set(
              name,
              result.failed && previous !== undefined
                ? previous
                : result.watched
            );
          }
        }

        return {
          name,
          ...result,
          cache,
          // A reused result was saved by the build that made it.
          cacheChanged: reused === undefined && result.cacheChanged,
          saved,
        };
      })
    );

    profile?.lap("collections");

    for (const name of [...this.#watched.keys(), ...this.#readFiles.keys()]) {
      if (!Object.hasOwn(config.collections, name)) {
        this.#watched.delete(name);
        this.#readFiles.delete(name);
      }
    }

    const checked = checkDocuments(loaded, config, profile);
    const { collections } = checked;

    const errors = [
      ...loaded.flatMap((collection) => collection.errors),
      ...checked.errors,
    ];

    const bodies = storedBodies(loaded);
    const bodiesFile = () => this.#store?.keep(bodies);
    const kept = collections.flatMap(({ documents }) => documents);

    const modules = [
      ...new Set(
        kept.flatMap(({ module }) => (module === undefined ? [] : [module]))
      ),
    ];

    const sourceModules = kept.flatMap(({ module, moduleText }) =>
      module === undefined || moduleText !== undefined ? [] : [module]
    );

    // Started here, so its folders are listed while the module is generated and written.
    const inputs = this.#snapshotInputs(snapshot, config, {
      documentFiles: loaded.flatMap(({ documents }) =>
        documents.flatMap(({ file }) => (file === undefined ? [] : [file]))
      ),
      empty: loaded.some(({ documents }) => documents.length === 0),
      errors,
      hasLockfile: key !== undefined,
      modules: sourceModules,
    });

    profile?.lap("references");
    const warnings = loaded.flatMap((collection) => collection.warnings);

    const serialized = collections.map(({ documents, name }) => ({
      name,
      serialized: documents.map((document) => document.serialized),
    }));

    const code = rebuilds ? undefined : contentModule(serialized);

    const images = [
      ...new Set([
        ...imagesOf(serialized),
        ...kept.flatMap((document) => document.moduleImages),
      ]),
    ].toSorted();

    profile?.lap("generate");
    let typesWritten = false;
    let generatedModules: string[] = [];

    // A build a change made stale leaves the files to the build after it.
    const current = this.#version === version;

    if (current) {
      const directory = path.join(root, OUTPUT);
      const savedBodies = bodiesFile();
      this.#writeContent(serialized, code);

      const slugs = collections.map(({ documents, name }) => ({
        name,
        slugs: documents.map((document) => document.slug),
      }));

      [typesWritten, generatedModules] = await Promise.all([
        writeTypes(directory, configPath, slugs),
        this.#writeGeneratedModules(kept),
        writeModules(directory, modules),
        this.#saveCaches(loaded, savedBodies),
      ]);
    }

    const tsconfigWarning = current
      ? await this.#firstTsconfigWarning(version)
      : undefined;

    if (tsconfigWarning !== undefined) {
      warnings.push(tsconfigWarning);
    }

    if (snapshot !== undefined && current) {
      await this.#saveSnapshot(snapshot, {
        documents: kept.length,
        generatedModules,
        images,
        inputs,
        warnings,
      });
    }

    profile?.lap("write");
    profile?.end(kept.length);

    return {
      bodiesFile,
      code: () => code ?? contentModule(serialized),
      collections: serialized,
      errors,
      images,
      profile,
      typesWritten,
      warnings,
    };
  }

  #replay(key: string): { build: Build; documents: number } | undefined {
    const { root } = this.#options;
    const snapshot = readSnapshot(this.#snapshotFile(), { key, root });

    if (snapshot === undefined) {
      return undefined;
    }

    let code: string;

    // Its stats matched, so it holds what the last build generated.
    try {
      code = readFileSync(path.join(root, OUTPUT, "content.js"), "utf-8");
    } catch {
      return undefined;
    }

    return {
      build: {
        bodiesFile: () => undefined,
        code: () => code,
        collections: undefined,
        errors: [],
        images: snapshot.images,
        profile: undefined,
        typesWritten: false,
        warnings: snapshot.warnings,
      },
      documents: snapshot.documents,
    };
  }

  /** What the build read, or `undefined` when it records no snapshot or the next build can't replay it. Never rejects, since nothing awaits it until the outputs are written. */
  async #snapshotInputs(
    snapshot: SnapshotStart | undefined,
    config: Config,
    {
      documentFiles,
      empty,
      errors,
      hasLockfile,
      modules,
    }: {
      /** Each loaded document's file, relative to the root. */
      documentFiles: readonly string[];
      /** Whether a collection has no documents. `directory()` then warns with a count of every file in its folder, which the snapshot doesn't list. */
      empty: boolean;
      errors: readonly ContentError[];
      /** Without one, a package upgrade would go unnoticed. */
      hasLockfile: boolean;
      modules: readonly string[];
    }
  ): Promise<Input[] | undefined> {
    const { configPath, root } = this.#options;

    // Errors are reported again by the next build. Any other loader, or a `directory()` whose patterns leave its folder, must run on every build.
    const replayable =
      snapshot !== undefined &&
      hasLockfile &&
      !empty &&
      errors.length === 0 &&
      Object.values(config.collections).every((collection) =>
        isReplayable(collection.loader.load)
      );

    if (!replayable) {
      return undefined;
    }

    try {
      return await snapshotInputs({
        documentFiles,
        files: [
          path.join(root, "tsconfig.json"),
          ...packageFiles(configPath, root),
          ...modules.map((module) => path.join(root, module)),
        ],
        imports: this.#dependencies,
        root,
        watched: this.watchTargets,
      });
    } catch {
      return undefined;
    }
  }

  async #saveSnapshot(
    snapshot: SnapshotStart,
    {
      documents,
      generatedModules,
      images,
      inputs,
      warnings,
    }: {
      documents: number;
      generatedModules: readonly string[];
      images: readonly string[];
      inputs: Promise<Input[] | undefined>;
      warnings: readonly string[];
    }
  ): Promise<void> {
    const { root } = this.#options;
    const [listed, cleared] = await Promise.all([inputs, snapshot.cleared]);

    if (listed === undefined || !cleared) {
      return;
    }

    try {
      writeSnapshot(this.#snapshotFile(), {
        documents,
        env: this.#envReads.snapshotEnv(snapshot.env),
        images,
        inputs: listed,
        key: snapshot.key,
        marker: snapshot.marker,
        outputs: [
          ...OUTPUTS.map((output) => path.join(root, OUTPUT, output)),
          ...generatedModules.map((module) => path.join(root, module)),
        ],
        root,
        warnings,
      });
    } catch {
      // Only a cache: a snapshot that isn't saved means the next build runs in full.
    }
  }

  #snapshotFile(): string {
    return path.join(this.#options.root, OUTPUT, "cache", "snapshot.json");
  }

  /** Dev and builds keep separate files, since `dev` can change what a transform returns. */
  #cacheFolder(): string {
    const { dev, root } = this.#options;

    return path.join(root, OUTPUT, "cache", dev ? "dev" : "build");
  }

  #cacheFile(name: string): string {
    return path.join(this.#cacheFolder(), `${name}.json`);
  }

  /** The collection's cache: read from disk under `key` unless forced, in memory only without one, or none when it would never be reused. */
  async #cacheOf(
    name: string,
    key: string | undefined
  ): Promise<EntryCache | undefined> {
    const { force = false, rebuilds, root } = this.#options;

    if (!rebuilds && key === undefined) {
      return undefined;
    }

    let cache = this.#caches.get(name);

    if (cache === undefined) {
      cache =
        key === undefined || force
          ? Promise.resolve(new Map())
          : readCache(this.#cacheFile(name), {
              collection: name,
              key,
              root,
              store: this.#store,
            });

      this.#caches.set(name, cache);
    }

    return await cache;
  }

  async #saveCaches(
    loaded: readonly {
      cache: EntryCache | undefined;
      cacheChanged: boolean;
      name: string;
      saved: string | undefined;
    }[],
    bodiesFile: string | undefined
  ): Promise<void> {
    // Any saved cache can point into one, since another dev server can have written it.
    const stopped = this.#store?.stoppedFolders() ?? [];

    await Promise.all(
      loaded.map(async ({ cache, cacheChanged, name, saved }) => {
        if (
          saved !== undefined &&
          cache !== undefined &&
          (cacheChanged ||
            stopped.length > 0 ||
            this.#savedBodies.get(name) !== bodiesFile)
        ) {
          this.#savedBodies.set(name, bodiesFile);

          await writeCache(this.#cacheFile(name), {
            bodiesFile,
            cache,
            collection: name,
            key: saved,
          });
        }
      })
    );

    removeFolders(stopped);
  }

  #writeContent(
    collections: readonly ModuleCollection[],
    code: string | undefined
  ): void {
    const written = this.#writtenContent;

    writeContent(
      path.join(this.#options.root, OUTPUT),
      () => (code === undefined ? contentPieces(collections) : [code]),
      {
        // Reading the file back to compare costs as much memory as every document.
        knownToDiffer:
          written !== undefined && !isDeepStrictEqual(collections, written),
      }
    );

    this.#writtenContent = collections;
  }

  async #writeGeneratedModules(
    documents: readonly BuiltDocument[]
  ): Promise<string[]> {
    const { root } = this.#options;
    const written = this.#writtenModules;

    if (await isDirectory(path.join(root, GENERATED_MODULES))) {
      this.#generatedModules ??= await generatedModuleFiles(root);
    } else {
      this.#generatedModules = new Set();
      written.clear();
    }

    const onDisk = this.#generatedModules;
    const kept = new Set<string>();

    await Promise.all(
      documents.map(async ({ module, moduleText }) => {
        if (module === undefined || moduleText === undefined) {
          return;
        }

        kept.add(module);
        onDisk.add(module);

        if (written.get(module) !== moduleText) {
          written.set(module, moduleText);
          await writeChanged(path.join(root, module), moduleText);
        }
      })
    );

    // A collection renamed by case only keeps its old folder on a case-insensitive file system, so `readdir` lists live modules under it.
    const live = new Set([...kept].map((file) => file.toLowerCase()));

    await Promise.all(
      [...onDisk].map(async (file) => {
        if (!live.has(file.toLowerCase())) {
          onDisk.delete(file);
          written.delete(file);
          await rm(path.join(root, file), { force: true });
        }
      })
    );

    return [...kept];
  }

  async #firstTsconfigWarning(version: number): Promise<string | undefined> {
    if (this.#checkedTsconfig) {
      return undefined;
    }

    const { root } = this.#options;
    let source: string | undefined;

    try {
      source = await readFile(path.join(root, "tsconfig.json"), "utf-8");
    } catch {
      source = undefined;
    }

    // A build made stale by now is dropped with its warnings, so the next one checks again.
    if (this.#version !== version) {
      return undefined;
    }

    this.#checkedTsconfig = true;

    // Paths can live in an extended or referenced tsconfig, which this does not follow.
    if (
      source === undefined ||
      source.includes(`"${MODULE_ID}`) ||
      source.includes('"extends"') ||
      source.includes('"references"')
    ) {
      return undefined;
    }

    return `tsconfig.json does not map "${MODULE_ID}", so its imports have no collection types. Add "paths": { "${MODULE_ID}*": ["./${OUTPUT}/content*"] } to compilerOptions.`;
  }
}

export {
  type Build,
  type BuilderOptions,
  ContentBuilder,
  MODULE_ID,
  MODULES_ID,
  type WatchTarget,
};
