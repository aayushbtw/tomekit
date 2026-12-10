import { execFile, spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, loadavg, totalmem } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import { median, ms } from "./breakdown.ts";
import { fixture } from "./fixtures.ts";

// oxlint-disable-next-line typescript/strict-void-return -- `promisify` types its callback as returning void; `execFile` also returns its child process.
const run = promisify(execFile);

const BIN = path.resolve(import.meta.dirname, "..", "node_modules", ".bin");

const TSC = path.join(BIN, "tsc");

const TOMEKIT = path.join(BIN, "tomekit");

const TIMEOUT = 120_000;

/** One site's TypeScript project inside a fixture, next to `.tomekit`. */
interface Project {
  directory: string;
  size: number;
  slug: string;
  usage: string;
}

interface CliSample {
  check: number;
  /** Megabytes, as tsc reports them. */
  memory: number;
  total: number;
  wall: number;
}

interface EditorSample {
  completion: number;
  /** Slugs the completion inside `posts.get("` offered. */
  completions: number;
  diagnostics: number;
  edit: number;
  hover: number;
  start: number;
}

interface Sample {
  cli: CliSample;
  editor: EditorSample;
}

interface Position {
  character: number;
  line: number;
}

interface TextDocument {
  languageId?: string;
  text?: string;
  uri: string;
  version?: number;
}

/** What the bench sends with a `textDocument/*` message. */
interface DocumentParams {
  contentChanges?: {
    range: { end: Position; start: Position };
    text: string;
  }[];
  position?: Position;
  textDocument: TextDocument;
}

interface InitializeParams {
  capabilities: { textDocument: { hover: { contentFormat: string[] } } };
  processId: number;
  rootUri: string;
  workspaceFolders: { name: string; uri: string }[];
}

type Params = DocumentParams | InitializeParams;

interface Message {
  error?: unknown;
  id?: number | string;
  method?: string;
  params?: Params;
  result?: unknown;
}

interface Pending {
  reject: (cause: Error) => void;
  resolve: (message: Message) => void;
}

function isMessage(value: unknown): value is Message {
  return value instanceof Object && ("id" in value || "method" in value);
}

function isLabeled(value: unknown): value is { label: string } {
  return (
    value instanceof Object &&
    "label" in value &&
    String(value.label) === value.label
  );
}

function isItems(value: unknown): value is { items: unknown[] } {
  return (
    value instanceof Object && "items" in value && Array.isArray(value.items)
  );
}

function isCompletion(
  value: unknown
): value is { items: unknown[] } | unknown[] {
  return isItems(value) || Array.isArray(value);
}

function isHover(value: unknown): value is { contents: unknown } {
  return value instanceof Object && "contents" in value;
}

function isInitialized(value: unknown): value is { capabilities: object } {
  return value instanceof Object && "capabilities" in value;
}

function isNull(value: unknown): value is null {
  return value === null;
}

/** A `tsc --lsp --stdio` process, spoken to over JSON-RPC. */
class LanguageServer {
  #buffer = Buffer.alloc(0);
  readonly #child: ChildProcessWithoutNullStreams;
  #id = 0;
  readonly #pending = new Map<number | string, Pending>();
  #stderr = "";

  constructor(cwd: string) {
    this.#child = spawn(TSC, ["--lsp", "--stdio"], { cwd });
    this.#child.stdout.on("data", (chunk: Buffer) => {
      this.#read(chunk);
    });
    this.#child.stderr.on("data", (chunk: Buffer) => {
      this.#stderr += chunk.toString();
    });
    this.#child.on("exit", (code) => {
      for (const pending of this.#pending.values()) {
        pending.reject(
          new Error(`tsc --lsp exited with ${code}:\n${this.#stderr}`)
        );
      }
    });
  }

  #read(chunk: Buffer) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);

    for (;;) {
      const end = this.#buffer.indexOf("\r\n\r\n");

      if (end === -1) {
        return;
      }

      const header = this.#buffer.subarray(0, end).toString();

      const length = Number(
        /Content-Length: (?<length>\d+)/iu.exec(header)?.groups?.length
      );

      const start = end + 4;

      if (this.#buffer.length < start + length) {
        return;
      }

      const message: unknown = JSON.parse(
        this.#buffer.subarray(start, start + length).toString()
      );

      this.#buffer = this.#buffer.subarray(start + length);

      if (isMessage(message)) {
        this.#receive(message);
      }
    }
  }

  #receive(message: Message) {
    const { id, method } = message;

    if (id === undefined) {
      return;
    }

    // The server asks the client to register capabilities; a client that answers nothing stalls it.
    if (method !== undefined) {
      this.#send({ id, result: null });

      return;
    }

    this.#pending.get(id)?.resolve(message);
    this.#pending.delete(id);
  }

  #send(message: Message) {
    this.#write(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  #write(text: string) {
    this.#child.stdin.write(
      `Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`
    );
  }

  async initialize(params: InitializeParams) {
    await this.request("initialize", isInitialized, params);
    // Without its empty params, tsc 7.0.2 starts no session and crashes on the next request.
    this.#write('{"jsonrpc":"2.0","method":"initialized","params":{}}');
  }

  async request<TResult>(
    method: string,
    isResult: (value: unknown) => value is TResult,
    params?: Params
  ): Promise<TResult> {
    this.#id += 1;
    const id = this.#id;
    const { promise, reject, resolve } = Promise.withResolvers<Message>();
    this.#pending.set(id, { reject, resolve });
    this.#send({ id, method, params });

    const timer = setTimeout(() => {
      reject(new Error(`tsc --lsp gave no answer to ${method}`));
    }, TIMEOUT);

    try {
      const { error, result } = await promise;

      if (error !== undefined || !isResult(result)) {
        throw new TypeError(
          `tsc --lsp answered ${method} with ${JSON.stringify(error ?? result).slice(0, 1000)}`
        );
      }

      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  notify(method: string, params?: Params) {
    this.#send({ method, params });
  }

  /** Every sample is taken by now, so a crash while shutting down, which tsc 7.0.2 sometimes has in its file watcher, costs nothing. */
  async close() {
    try {
      await this.request("shutdown", isNull);
      this.notify("exit");
      await once(this.#child, "exit", { signal: AbortSignal.timeout(5000) });
    } catch {
      this.#child.kill();
    }
  }
}

function slugAt(index: number): string {
  return `post-${String(index).padStart(5, "0")}`;
}

/** What a site does with a collection: every reading member and generated type, in one file. Literal lookups use `?.`, so it also compiles against an empty collection, where every lookup may be `undefined`. */
function usageOf(slug: string): string {
  return `import { collections, posts } from "tomekit/content";
import type { CollectionName, DocumentOf, SlugOf } from "tomekit/content";

declare const param: string;

export const known = posts.get(${JSON.stringify(slug)})?.metadata.title;

export const maybe = posts.get(param)?.metadata.description;

export function title(post: DocumentOf<"posts">): string {
  return post.metadata.title;
}

export const narrowed = posts.has(param) ? title(posts.get(param)) : undefined;

export const slugs: readonly SlugOf<"posts">[] = posts.slugs();

export const tagged = posts
  .documents()
  .filter((post) => !post.metadata.draft && post.metadata.tags.includes("tag-1"))
  .map((post) => ({ slug: post.slug, title: title(post) }));

export const name: CollectionName = "posts";

export const all = collections
  .names()
  .flatMap((each) => collections.get(each).documents());
`;
}

const TSCONFIG = {
  compilerOptions: {
    module: "esnext",
    moduleResolution: "bundler",
    noEmit: true,
    paths: { "tomekit/content*": ["../.tomekit/content*"] },
    skipLibCheck: true,
    strict: true,
    target: "es2023",
    types: [],
  },
  include: ["usage.ts", "../.tomekit"],
};

/** The slugs `content.d.ts` lists for `posts`. */
function slugCount(types: string): number {
  const union = /^ {2}"posts": (?<union>.*);$/mu.exec(types)?.groups?.union;

  if (union === undefined) {
    throw new TypeError("content.d.ts lists no slugs for posts");
  }

  return union === "never" ? 0 : union.split(" | ").length;
}

/** Its own folder: `tsc --lsp` only finds a `tsconfig.json`, which in the fixture root would change how Vite builds it for `run.ts`. */
async function prepare(size: number): Promise<Project> {
  const root = await fixture(size, "plain");
  await run(TOMEKIT, ["build"], { cwd: root });

  const listed = slugCount(
    await readFile(path.join(root, ".tomekit", "content.d.ts"), "utf-8")
  );

  if (listed !== size) {
    throw new TypeError(`content.d.ts lists ${listed} slugs, not ${size}`);
  }

  const directory = path.join(root, "typecheck");
  const slug = slugAt(Math.max(size - 1, 0));
  const usage = usageOf(slug);

  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "tsconfig.json"),
    JSON.stringify(TSCONFIG, null, 2)
  );
  await writeFile(path.join(directory, "usage.ts"), usage);

  return { directory, size, slug, usage };
}

function statistic(output: string, label: string): number {
  const value = new RegExp(`^${label}:\\s+([\\d.]+)`, "mu").exec(output)?.[1];

  if (value === undefined) {
    throw new TypeError(`tsc printed no "${label}":\n${output}`);
  }

  return Number(value);
}

async function checkCli({ directory }: Project): Promise<CliSample> {
  const start = performance.now();

  try {
    const { stdout } = await run(
      TSC,
      ["-p", "tsconfig.json", "--extendedDiagnostics"],
      { cwd: directory }
    );

    const wall = performance.now() - start;

    if (stdout.includes("error TS")) {
      throw new Error(stdout);
    }

    return {
      check: statistic(stdout, "Check time") * 1000,
      memory: statistic(stdout, "Memory used") / 1024,
      total: statistic(stdout, "Total time") * 1000,
      wall,
    };
  } catch (error) {
    throw new Error(`tsc failed in ${directory}`, { cause: error });
  }
}

function positionAt(text: string, offset: number): Position {
  const lines = text.slice(0, offset).split("\n");

  return { character: lines.at(-1)?.length ?? 0, line: lines.length - 1 };
}

function positionAfter(text: string, needle: string): Position {
  const index = text.indexOf(needle);

  if (index === -1) {
    throw new TypeError(`usage.ts has no "${needle}"`);
  }

  return positionAt(text, index + needle.length);
}

async function timed<TResult>(
  task: () => Promise<TResult>
): Promise<[number, TResult]> {
  const start = performance.now();
  const result = await task();

  return [performance.now() - start, result];
}

async function assertClean(server: LanguageServer, uri: string) {
  const report = await server.request("textDocument/diagnostic", isItems, {
    textDocument: { uri },
  });

  if (report.items.length > 0) {
    throw new Error(
      `tsc --lsp reported errors: ${JSON.stringify(report.items)}`
    );
  }
}

/** A fresh server per sample, so none starts with the last one's project loaded. */
async function checkEditor({
  directory,
  size,
  slug,
  usage,
}: Project): Promise<EditorSample> {
  const root = pathToFileURL(directory).href;
  const uri = pathToFileURL(path.join(directory, "usage.ts")).href;
  const spawned = performance.now();
  const server = new LanguageServer(directory);

  try {
    await server.initialize({
      capabilities: {
        textDocument: { hover: { contentFormat: ["markdown"] } },
      },
      processId: process.pid,
      rootUri: root,
      workspaceFolders: [{ name: "typecheck", uri: root }],
    });

    const start = performance.now() - spawned;

    const [diagnostics] = await timed(async () => {
      server.notify("textDocument/didOpen", {
        textDocument: {
          languageId: "typescript",
          text: usage,
          uri,
          version: 1,
        },
      });
      await assertClean(server, uri);
    });

    const [completion, list] = await timed(
      async () =>
        await server.request("textDocument/completion", isCompletion, {
          position: positionAfter(usage, 'posts.get("'),
          textDocument: { uri },
        })
    );

    const items = isItems(list) ? list.items : list;

    const slugs = new Set(
      Array.from({ length: size }, (_, index) => slugAt(index))
    );

    // Not every `post-` label: without known slugs, tsc offers the literal already typed.
    const completions = items.filter(
      (item) => isLabeled(item) && slugs.has(item.label)
    ).length;

    if (size > 0 && completions === 0) {
      throw new Error(
        `completion inside posts.get(" offered no slugs: ${JSON.stringify(list).slice(0, 500)}`
      );
    }

    const [hover, hovered] = await timed(
      async () =>
        await server.request("textDocument/hover", isHover, {
          position: positionAfter(usage, "return post.metadata.t"),
          textDocument: { uri },
        })
    );

    if (!JSON.stringify(hovered.contents).includes("title: string")) {
      throw new Error(
        `hover on metadata.title showed ${JSON.stringify(hovered)}`
      );
    }

    const edited = `export const edited = posts.get(${JSON.stringify(slug)})?.metadata.date;\n`;

    const [edit] = await timed(async () => {
      server.notify("textDocument/didChange", {
        contentChanges: [
          {
            range: {
              end: positionAt(usage, usage.length),
              start: positionAt(usage, usage.length),
            },
            text: edited,
          },
        ],
        textDocument: { uri, version: 2 },
      });
      await assertClean(server, uri);
    });

    return { completion, completions, diagnostics, edit, hover, start };
  } finally {
    await server.close();
  }
}

/** Sizes take turns, each round starting from the next one, so drift over the run favors none of them. */
async function rounds(
  projects: readonly Project[],
  count: number
): Promise<Map<number, Sample[]>> {
  const samples = new Map<number, Sample[]>(
    projects.map((project) => [project.size, []])
  );

  for (let round = 0; round < count; round += 1) {
    const first = round % projects.length;

    for (const project of [
      ...projects.slice(first),
      ...projects.slice(0, first),
    ]) {
      const cli = await checkCli(project);
      const editor = await checkEditor(project);
      samples.get(project.size)?.push({ cli, editor });
    }
  }

  return samples;
}

interface Metric {
  format: (value: number) => string;
  label: string;
  value: (sample: Sample) => number;
}

/** Sub-100 ms latencies keep a decimal, since editor requests often take a few. */
function duration(value: number): string {
  return value < 100 ? `${value.toFixed(1)} ms` : ms(value);
}

function megabytes(value: number): string {
  return `${Math.round(value)} MB`;
}

const CLI: Metric[] = [
  { format: duration, label: "Wall", value: ({ cli }) => cli.wall },
  { format: duration, label: "Total", value: ({ cli }) => cli.total },
  { format: duration, label: "Check", value: ({ cli }) => cli.check },
  { format: megabytes, label: "Memory", value: ({ cli }) => cli.memory },
];

const EDITOR: Metric[] = [
  { format: duration, label: "Start", value: ({ editor }) => editor.start },
  {
    format: duration,
    label: "First diagnostics",
    value: ({ editor }) => editor.diagnostics,
  },
  {
    format: duration,
    label: "Completion",
    value: ({ editor }) => editor.completion,
  },
  {
    format: String,
    label: "Slugs offered",
    value: ({ editor }) => editor.completions,
  },
  { format: duration, label: "Hover", value: ({ editor }) => editor.hover },
  {
    format: duration,
    label: "Diagnostics after edit",
    value: ({ editor }) => editor.edit,
  },
];

function cell({ format, value }: Metric, samples: readonly Sample[]): string {
  const values = samples.map(value);

  return `${format(median(values))} (${format(Math.min(...values))}–${format(Math.max(...values))})`;
}

function table(
  title: string,
  metrics: readonly Metric[],
  samples: Map<number, Sample[]>
): string {
  const lines = [...samples].map(
    ([size, each]) =>
      `| ${size} | ${metrics.map((metric) => cell(metric, each)).join(" | ")} |`
  );

  return [
    `### ${title}`,
    "",
    `| Slugs | ${metrics.map(({ label }) => label).join(" | ")} |`,
    `| --- |${" --- |".repeat(metrics.length)}`,
    ...lines,
    "",
  ].join("\n");
}

function load(): string {
  return loadavg()
    .map((value) => value.toFixed(2))
    .join(" ");
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { runs: { default: "5", type: "string" } },
});

const sizes = positionals.map(Number);
const runs = Number(values.runs);

if (
  ![...sizes, runs].every((value) => Number.isInteger(value) && value >= 0) ||
  runs === 0
) {
  throw new TypeError("usage: typecheck.ts <size>... [--runs <count>]");
}

const { stdout: version } = await run(TSC, ["--version"]);

console.log(
  `Node ${process.version}, TypeScript ${version.replace("Version", "").trim()}, ${cpus()[0]?.model ?? "unknown CPU"} x${cpus().length}, ${Math.round(totalmem() / 1024 ** 3)} GB. Load average at start: ${load()}.\n`
);

const projects: Project[] = [];

for (const size of sizes.length > 0 ? sizes : [0, 1000, 10_000]) {
  projects.push(await prepare(size));
}

const samples = await rounds(projects, runs);

console.log(
  `Medians of ${runs} runs, (min–max). Slugs is the size of the union in .tomekit/content.d.ts; 0 is an empty collection.\n`
);

console.log(table("tsc --extendedDiagnostics", CLI, samples));

console.log(table("tsc --lsp", EDITOR, samples));

console.log(`Load average at end: ${load()}.`);
