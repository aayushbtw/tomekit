import path from "node:path";
import { parseArgs } from "node:util";

import { ContentBuilder } from "./builder";
import type { Build, BuilderOptions } from "./builder";
import { BrokenContentError } from "./errors";
import { OUTPUT } from "./generate";
import { FileWatcher } from "./watcher";

const USAGE = `Usage: tomekit <command> [--config <file>] [--force]

Commands:
  build  Build your collections into ${OUTPUT} once. Fails on broken content.
  watch  Build, then rebuild whenever content or the config changes.

Options:
  --config <file>  The config file, relative to the current folder. Default: tomekit.config.ts
  --force          Build without reading .tomekit/cache, then write it again.`;

const OPTIONS = {
  config: { default: "tomekit.config.ts", type: "string" },
  force: { default: false, type: "boolean" },
} as const;

type CliLogger = Pick<Console, "error" | "info" | "warn">;

interface CliOptions {
  logger: CliLogger;
  root: string;
  /** Stops `watch`. Without one, it runs until the process ends. */
  signal?: AbortSignal;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Logs a build's warnings and errors. Returns whether its content is free of errors. */
function report(build: Build, logger: CliLogger, started: number): boolean {
  for (const warning of build.warnings) {
    logger.warn(`[tomekit] ${warning}`);
  }

  if (build.profile !== undefined) {
    logger.info(`[tomekit] ${build.profile.summary()}`);
  }

  if (build.errors.length > 0) {
    logger.error(`[tomekit] ${new BrokenContentError(build.errors).message}`);

    return false;
  }

  logger.info(
    `[tomekit] built ${OUTPUT}/content.js in ${Math.round(performance.now() - started)} ms`
  );

  return true;
}

async function buildOnce(builder: ContentBuilder, logger: CliLogger) {
  const started = performance.now();

  try {
    return report(await builder.load(), logger, started);
  } catch (error) {
    logger.error(`[tomekit] ${errorMessage(error)}`);

    return false;
  }
}

async function watch(
  options: BuilderOptions,
  { logger, signal }: CliOptions
): Promise<void> {
  const watcher = new FileWatcher(async (files) => {
    const changed = files.filter((file) => builder.changed(file));

    if (changed.length > 0) {
      await buildOnce(builder, logger);
    }
  });

  const builder = new ContentBuilder({
    ...options,
    onWatch: (targets) => {
      watcher.watch(targets);
    },
  });

  signal?.addEventListener("abort", () => {
    watcher.close();
  });

  await buildOnce(builder, logger);
}

function parseCommand(args: readonly string[]): Command {
  let parsed: ReturnType<
    typeof parseArgs<{ allowPositionals: true; options: typeof OPTIONS }>
  >;

  try {
    parsed = parseArgs({
      allowPositionals: true,
      args: [...args],
      options: OPTIONS,
    });
  } catch (error) {
    return { issue: errorMessage(error) };
  }

  const [command, ...rest] = parsed.positionals;

  if (command === undefined) {
    return { issue: undefined };
  }

  if (command !== "build" && command !== "watch") {
    return { issue: `Unknown command "${command}".` };
  }

  if (rest.length > 0) {
    return { issue: `Unexpected argument "${rest.join(" ")}".` };
  }

  const { config, force } = parsed.values;

  return { command, config, force };
}

/**
 * Runs the `tomekit` command with these arguments. Returns the exit code;
 * `watch` returns once its first build is done and keeps watching.
 */
async function run(args: readonly string[], options: CliOptions) {
  const { logger, root } = options;
  const parsed = parseCommand(args);

  if ("issue" in parsed) {
    logger.error(
      parsed.issue === undefined ? USAGE : `${parsed.issue}\n\n${USAGE}`
    );

    return 1;
  }

  const { command, config, force } = parsed;
  const configPath = path.resolve(root, config);

  if (command === "watch") {
    await watch(
      { configPath, dev: true, force, rebuilds: true, root },
      options
    );

    return 0;
  }

  const builder = new ContentBuilder({
    configPath,
    dev: false,
    force,
    rebuilds: false,
    root,
  });

  return (await buildOnce(builder, logger)) ? 0 : 1;
}

type Command =
  | { command: "build" | "watch"; config: string; force: boolean }
  /** `undefined` when no command was given, so only the usage is shown. */
  | { issue: string | undefined };

export { type CliLogger, type CliOptions, run };
