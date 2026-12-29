/*
 * This oracle owns what `directory(folder, { files }).load(context)` returns:
 * which files become entries, issues or the empty warning, their slugs and
 * order, and the same result again on every reload. It owns
 * `src/directory.ts#directory`.
 *
 * ```ts
 * directory("content/posts", { files: ["**\/*.md", "!drafts/**"] }).load(context)
 * // → an entry per matched readable file, an issue per matched unreadable one
 * // → the same result wherever "!drafts/**" sits in the list
 * // → slug: frontmatter `slug`, else "guides/setup" for guides/setup.md
 * // → entries in file path order: "B.md" before "a.md" before "sub/g.md"
 * // → a reload equal to a fresh load, after any edit
 * ```
 *
 * Why does `**\/*.md` skip `.hid/g.md` and `linkdir/g.md`, a symlink to
 * `sub`, while `.hid/*.md` and `linkdir/*.md` load them? A dot-named file or
 * folder, and anything under a symlinked folder, is left out unless a pattern
 * segment names it: a literal name, or `.*` for a dot name.
 *
 * Three parts make this easy to get wrong. The walk is a `readdir` walk that
 * runs when every include is `**\/*<extension>` and nothing is excluded; any
 * other list goes through `fs.glob`, so the two must agree. The `!` patterns
 * are matched per file, apart from the includes, and only `folder/**` makes
 * `fs.glob` skip a folder. The parse cache lets a
 * rebuilding load reuse a file's last result while its size, mtime and ctime match.
 *
 * Selection: for every tree and pattern list, the entries are exactly the
 * files whose path inside the folder matches some include and no `!` pattern,
 * a matched file that can't be read is an issue instead, `load` returns, and no
 * match gives the "collection is empty" warning (collections.md, "Files in a
 * directory"; the test "reports a file it cannot read"). Decision by Aayush
 * (GitHub aayushbtw), 2026-12-07: dot names and symlinked folders are skipped
 * as above, and extension matching ignores case on macOS only. A broken
 * symlink is a matched file that can't be read. `!` placement: moving a `!`
 * pattern, or adding one that matches nothing, gives the same result ("wherever
 * it sits in the list"). Adding one moves a walk list onto `fs.glob`. Slug: the
 * frontmatter `slug` when it is a non-empty string, else the path inside the
 * folder without its last extension (collections.md, the `directory` JSDoc).
 * Order: code-unit order of that path, extension included. Decision by Aayush
 * (GitHub aayushbtw), 2026-12-07: file path order, not a display order.
 * Reload: after every sequence of writes, deletes, renames and symlink
 * retargets, one rebuilding loader returns what a fresh load does, including an edit
 * that keeps size and mtime.
 *
 * The model is a small glob matcher over the plan's tree, written from the
 * rules above, not from `fs.glob`: `**` and `*` skip dot names, only a literal
 * segment enters a symlinked folder, and `**` never does. Histories draw trees
 * from fixed name lists that hold dot names, symlinks to files, folders and
 * nothing, unreadable files, extension case variants and a folder named
 * `!drafts`, and pattern lists from a segment grammar. Constructed histories
 * enter each boundary. Order,
 * `!` placement and reload are relations, checked on the loads themselves.
 *
 * Limits: patterns use `**`, `*` with a `.` prefix or an extension suffix, and
 * literal names; no braces, `?`, classes, extglobs, trailing `/` or `..`.
 * Names have no case variants beyond the extension, since macOS file systems
 * ignore case and macOS globbing ignores case in the whole name. Names are
 * Markdown or have no extension, so YAML and JSON files, extensions
 * `directory()` can't read and the `slug` option are judged only by
 * directory.test.ts. No dot-named
 * file without a further extension, whose slug no rule decides. The folder is
 * always a readable `content/posts` inside the root, so the folder issues, the
 * paths built for the root itself or a folder outside it, and a folder that
 * can be listed but not searched, the one place the symlink check changes a
 * result, are not judged. The empty warning's text and file count, issue
 * messages and causes, and parse issues are judged only by the reload law,
 * which compares loads that share them. `watch()`'s arguments, the
 * `STABLE_ENTRIES` and `REPLAYABLE` markers and the profile serve the builder,
 * and no law here states them. The walk, the `folder/**` skip and the parse
 * cache change what a load costs, not what it returns, and a work bound judges
 * no test that reads files, so no law sees them. Node older than 24.22 enters
 * symlinked folders under `fs.glob`, so the walk's Node check is judged only
 * there. POSIX only.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { differs, oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation, Verdict } from "@tanstack/oracles";
import * as fc from "fast-check";

import { directory, REBUILDS } from "../src/directory";
import type { Entry, FileInfo, LoadResult } from "../src/index";
import { isObject, isString } from "../src/kind";

const FOLDER = "content/posts";
const PREFIX = `${FOLDER}/`;
const OUTSIDE = "../outside.md";
const OUTSIDE_TEXT = "---\ntitle: Outside\n---\nOutside\n";
const EMPTY = "so the collection is empty";
const NO_MATCH = "!**/nomatch";

// Whole seconds, so every write can restore it exactly and only ctime moves.
const MTIME = 1000;
const SEEDS = [20_261_207];
const MAX_FILES = 8;
const MAX_LINKS = 3;
const MAX_STEPS = 4;

// Stops symlink cycles, eg `sub/linkdir` → `sub`; deeper than any pattern of the grammar reaches.
const MAX_DEPTH = 6;

const FOLDERS = [
  "",
  "sub",
  "sub/deep",
  "drafts",
  "!drafts",
  "x.md",
  ".hid",
  "sub/.e",
  "über",
] as const;

const NAMES = [
  "a.md",
  "f.MD",
  "B.Md",
  "c.mdx",
  "sp ace.md",
  "über.md",
  "e.markdown",
  "notes",
  ".d.md",
  "g.md",
  "x.md",
] as const;

const LINK_FOLDERS = ["", "sub"] as const;
const LINK_NAMES = ["link.md", "linkdir", "y.md", "lnk"] as const;

// Relative to the collection folder.
const LINK_TARGETS = [
  "a.md",
  "sub/g.md",
  "sub",
  "drafts",
  ".hid",
  "nowhere.md",
  OUTSIDE,
] as const;

const SEGMENTS = [
  "**",
  "*",
  "*.md",
  "*.mdx",
  "*.MD",
  ".*",
  ".*.md",
  "sub",
  "deep",
  "drafts",
  "x.md",
  ".hid",
  "linkdir",
  "a.md",
  "g.md",
  "notes",
  "über.md",
] as const;

const SLUGS = ["none", "hello", "a/b"] as const;
const ALL_SLUGS = [...SLUGS, "empty", "number"] as const;

type Slug = (typeof ALL_SLUGS)[number];

type Title = "A" | "B";

type FilesOption = string | readonly string[] | undefined;

const SLUG_LINES: Record<Slug, string> = {
  "a/b": "slug: a/b\n",
  empty: 'slug: ""\n',
  hello: "slug: hello\n",
  none: "",
  number: "slug: 3\n",
};

const LAW_SELECTION = "selection";
const LAW_PLACEMENT = "! placement";
const LAW_SLUG = "slug";
const LAW_ORDER = "order";
const LAW_RELOAD = "reload";

interface FileSpec {
  folder: string;
  frontmatter: boolean;
  name: string;
  readable: boolean;
  slug: Slug;
  title: Title;
}

interface LinkSpec {
  folder: string;
  name: string;
  target: string;
}

interface TreeSpec {
  files: readonly FileSpec[];
  links: readonly LinkSpec[];
}

interface PatternSpec {
  negate: boolean;
  segments: readonly string[];
}

/** `default` leaves `files` out, `string` passes a one-pattern list as a string. */
interface FilesSpec {
  form: "default" | "list" | "string";
  patterns: readonly PatternSpec[];
}

interface SelectionHistory {
  files: FilesSpec;
  tree: TreeSpec;
}

interface PlacementHistory {
  addNoMatch: boolean;
  moves: readonly number[];
  patterns: readonly PatternSpec[];
  tree: TreeSpec;
}

type StepSpec =
  | { file: number; kind: "delete" }
  | { file: number; folder: string; kind: "rename"; name: string }
  | { kind: "retarget"; link: number; target: string }
  | {
      file: number;
      kind: "write";
      sameSize: boolean;
      slug: Slug;
      title: Title;
    };

interface ReloadHistory {
  files: FilesSpec;
  steps: readonly StepSpec[];
  tree: TreeSpec;
}

function fileArbitrary(slugs: readonly Slug[]): fc.Arbitrary<FileSpec> {
  return fc.record({
    folder: fc.constantFrom(...FOLDERS),
    frontmatter: fc.boolean(),
    name: fc.constantFrom(...NAMES),
    readable: fc.oneof(
      { arbitrary: fc.constant(true), weight: 5 },
      { arbitrary: fc.constant(false), weight: 1 }
    ),
    slug: fc.constantFrom(...slugs),
    title: fc.constantFrom<Title>("A", "B"),
  });
}

function treeArbitrary(slugs: readonly Slug[]): fc.Arbitrary<TreeSpec> {
  return fc.record({
    files: fc.array(fileArbitrary(slugs), { maxLength: MAX_FILES }),
    links: fc.array(
      fc.record({
        folder: fc.constantFrom(...LINK_FOLDERS),
        name: fc.constantFrom(...LINK_NAMES),
        target: fc.constantFrom(...LINK_TARGETS),
      }),
      { maxLength: MAX_LINKS }
    ),
  });
}

// Weighted so most lists match some file.
const patternArbitrary: fc.Arbitrary<PatternSpec> = fc.record({
  negate: fc.oneof(
    { arbitrary: fc.constant(false), weight: 3 },
    { arbitrary: fc.constant(true), weight: 1 }
  ),
  segments: fc.array(
    fc.oneof(
      { arbitrary: fc.constantFrom("**", "*.md"), weight: 5 },
      { arbitrary: fc.constantFrom(...SEGMENTS), weight: 2 }
    ),
    { maxLength: 3, minLength: 1 }
  ),
});

const filesArbitrary: fc.Arbitrary<FilesSpec> = fc.record({
  form: fc.constantFrom<FilesSpec["form"]>("list", "string", "default"),
  patterns: fc.array(patternArbitrary, { maxLength: 4 }),
});

const stepArbitrary: fc.Arbitrary<StepSpec> = fc.oneof(
  fc.record({
    file: fc.nat(7),
    kind: fc.constant("write" as const),
    sameSize: fc.boolean(),
    slug: fc.constantFrom(...ALL_SLUGS),
    title: fc.constantFrom<Title>("A", "B"),
  }),
  fc.record({ file: fc.nat(7), kind: fc.constant("delete" as const) }),
  fc.record({
    file: fc.nat(7),
    folder: fc.constantFrom(...FOLDERS),
    kind: fc.constant("rename" as const),
    name: fc.constantFrom(...NAMES),
  }),
  fc.record({
    kind: fc.constant("retarget" as const),
    link: fc.nat(2),
    target: fc.constantFrom(...LINK_TARGETS),
  })
);

function file(
  folder: string,
  name: string,
  { readable = true, slug = "none" }: { readable?: boolean; slug?: Slug } = {}
): FileSpec {
  return { folder, frontmatter: true, name, readable, slug, title: "A" };
}

function link(folder: string, name: string, target: string): LinkSpec {
  return { folder, name, target };
}

function pattern(text: string): PatternSpec {
  const negate = text.startsWith("!");

  return { negate, segments: (negate ? text.slice(1) : text).split("/") };
}

function list(...patterns: string[]): FilesSpec {
  return { form: "list", patterns: patterns.map(pattern) };
}

/** First, so these win any name clash. */
function withNodes(
  tree: TreeSpec,
  files: readonly FileSpec[],
  links: readonly LinkSpec[] = []
): TreeSpec {
  return {
    files: [...files, ...tree.files].slice(0, MAX_FILES),
    links: [...links, ...tree.links].slice(0, MAX_LINKS),
  };
}

interface FileNode {
  kind: "file";
  path: string;
  readable: boolean;
  /** The frontmatter's `slug`, as the text writes it. */
  slug: Slug;
  text: string;
}

interface LinkNode {
  kind: "link";
  path: string;
  target: string;
}

type TreeNode = FileNode | LinkNode;

/** The model reads the platform: extension matching ignores case on macOS only. */
interface TreePlan {
  files: FilesOption;
  nodes: readonly TreeNode[];
  platform: string;
}

function join(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

function ancestors(at: string): string[] {
  const parts = at.split("/");

  return parts
    .slice(0, -1)
    .map((_, index) => parts.slice(0, index + 1).join("/"));
}

function textOf(
  spec: Pick<FileSpec, "frontmatter" | "slug" | "title">
): string {
  return spec.frontmatter
    ? `---\ntitle: ${spec.title}\n${SLUG_LINES[spec.slug]}---\n${spec.title}\n`
    : `${spec.title}\n`;
}

/** Same size: the title is the only `A` or `B` in the text. */
function swapTitle(text: string): string {
  return text.replaceAll(/[AB]/gu, (letter) => (letter === "A" ? "B" : "A"));
}

/** Compared without case, so the tree is legal on case-insensitive file systems. */
class Names {
  readonly #folders = new Set<string>();
  readonly #taken = new Set<string>();

  claim(at: string): boolean {
    const key = at.toLowerCase();
    const above = ancestors(key);

    if (
      this.#taken.has(key) ||
      this.#folders.has(key) ||
      above.some((folder) => this.#taken.has(folder))
    ) {
      return false;
    }

    this.#taken.add(key);

    for (const folder of above) {
      this.#folders.add(folder);
    }

    return true;
  }

  release(at: string): void {
    this.#taken.delete(at.toLowerCase());
  }
}

function fileNode(at: string, spec: FileSpec): FileNode {
  return {
    kind: "file",
    path: at,
    readable: spec.readable,
    slug: spec.frontmatter ? spec.slug : "none",
    text: textOf(spec),
  };
}

/** The legal tree: a node whose path clashes with an earlier one is dropped. */
function resolveTree(spec: TreeSpec, names = new Names()): TreeNode[] {
  const nodes: TreeNode[] = [];

  for (const spec_ of spec.files) {
    const at = join(spec_.folder, spec_.name);

    if (names.claim(at)) {
      nodes.push(fileNode(at, spec_));
    }
  }

  for (const { folder, name, target } of spec.links) {
    const at = join(folder, name);

    if (names.claim(at)) {
      nodes.push({ kind: "link", path: at, target });
    }
  }

  return nodes;
}

function patternText({ negate, segments }: PatternSpec): string {
  return `${negate ? "!" : ""}${segments.join("/")}`;
}

function optionOf({ form, patterns }: FilesSpec): FilesOption {
  const texts = patterns.map(patternText);

  if (form === "default") {
    return undefined;
  }

  return form === "string" && texts.length === 1 ? texts[0] : texts;
}

function resolveSelection(history: SelectionHistory): TreePlan {
  return {
    files: optionOf(history.files),
    nodes: resolveTree(history.tree),
    platform: process.platform,
  };
}

/** What a name in a folder is, after following a symlink. A broken symlink is a file that can't be read. */
type Child =
  | {
      kind: "file";
      readable: boolean;
      slug: Slug;
      source: "broken" | "file" | "link";
    }
  | { kind: "folder"; linked: boolean; real: string };

/**
 * A path the patterns reach, whether it went through a symlinked folder, and
 * whether no rule decides that it matches: a file named before a trailing
 * `**`, eg `a.md` for `a.md/**` or `*.md/**`.
 */
interface Reached {
  child: Child;
  linked: boolean;
  open?: boolean;
}

/** Records a match, keeping a decided one over an open one. */
function mark(found: Map<string, Reached>, at: string, reached: Reached): void {
  if (found.get(at)?.open !== false) {
    found.set(at, reached);
  }
}

function targetOf(nodes: readonly TreeNode[], target: string): Child {
  if (target === OUTSIDE) {
    return { kind: "file", readable: true, slug: "none", source: "link" };
  }

  const found = nodes.find((node) => node.path === target);

  if (found?.kind === "file") {
    return {
      kind: "file",
      readable: found.readable,
      slug: found.slug,
      source: "link",
    };
  }

  return nodes.some((node) => node.path.startsWith(`${target}/`))
    ? { kind: "folder", linked: true, real: target }
    : { kind: "file", readable: false, slug: "none", source: "broken" };
}

function childrenOf(
  nodes: readonly TreeNode[],
  real: string
): Map<string, Child> {
  const prefix = real === "" ? "" : `${real}/`;
  const children = new Map<string, Child>();

  for (const node of nodes) {
    if (node.path.startsWith(prefix)) {
      const [name = "", ...below] = node.path.slice(prefix.length).split("/");

      if (below.length > 0) {
        children.set(name, {
          kind: "folder",
          linked: false,
          real: prefix + name,
        });
      } else if (node.kind === "file") {
        children.set(name, {
          kind: "file",
          readable: node.readable,
          slug: node.slug,
          source: "file",
        });
      } else {
        children.set(name, targetOf(nodes, node.target));
      }
    }
  }

  return children;
}

/** Where the last extension starts, or the end when there is none. A leading dot is not one. */
function extensionStart(name: string): number {
  const dot = name.lastIndexOf(".");

  return dot > 0 ? dot : name.length;
}

function sameExtension(left: string, right: string, platform: string): boolean {
  return platform === "darwin"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function segmentMatches(
  segment: string,
  name: string,
  platform: string
): boolean {
  const star = segment.indexOf("*");

  if (star === -1) {
    const left = extensionStart(segment);
    const right = extensionStart(name);

    return (
      segment.slice(0, left) === name.slice(0, right) &&
      sameExtension(segment.slice(left), name.slice(right), platform)
    );
  }

  const prefix = segment.slice(0, star);
  const suffix = segment.slice(star + 1);

  if (name.startsWith(".") && !prefix.startsWith(".")) {
    return false;
  }

  return (
    name.length >= prefix.length + suffix.length &&
    name.startsWith(prefix) &&
    sameExtension(name.slice(name.length - suffix.length), suffix, platform)
  );
}

interface Walk {
  linked: boolean;
  real: string;
  virtual: string;
}

interface SegmentStep {
  below: boolean;
  matches: boolean;
}

function stepInto(
  head: string,
  name: string,
  child: Child,
  platform: string
): SegmentStep {
  const linked = child.kind === "folder" && child.linked;

  if (head === "**") {
    // `**` matches no dot name and never enters a symlinked folder.
    const matches = !name.startsWith(".") && !linked;

    return { below: matches, matches };
  }

  return {
    // Only a literal segment names a symlinked folder.
    below: !(linked && head.includes("*")),
    matches: segmentMatches(head, name, platform),
  };
}

/** Every path one pattern's segments reach, files and folders, from one folder. */
function collect(
  plan: TreePlan,
  segments: readonly string[],
  at: Walk,
  found: Map<string, Reached>
): void {
  const [head, ...rest] = segments;

  if (head === undefined) {
    return;
  }

  const globstar = head === "**";

  for (const [name, child] of childrenOf(plan.nodes, at.real)) {
    const { below, matches } = stepInto(head, name, child, plan.platform);

    if (matches) {
      const next: Walk = {
        linked: at.linked || (child.kind === "folder" && child.linked),
        real: child.kind === "folder" ? child.real : "",
        virtual: join(at.virtual, name),
      };

      // A trailing `**` matches no segment too, so `a/**` reaches `a`.
      if (rest.every((segment) => segment === "**")) {
        mark(found, next.virtual, {
          child,
          linked: next.linked,
          open: !globstar && rest.length > 0 && child.kind === "file",
        });
      }

      if (below && child.kind === "folder" && (globstar || rest.length > 0)) {
        collect(plan, globstar ? segments : rest, next, found);
      }
    }
  }

  if (globstar && rest.length > 0) {
    collect(plan, rest, at, found);
  }
}

function patternsOf(files: FilesOption): string[] {
  return files === undefined ? ["**/*.md"] : [files].flat();
}

interface Matches {
  excluded: Map<string, Reached>;
  included: Map<string, Reached>;
}

function matchesOf(plan: TreePlan): Matches {
  const matches: Matches = { excluded: new Map(), included: new Map() };

  for (const text of patternsOf(plan.files)) {
    const negate = text.startsWith("!");

    collect(
      plan,
      (negate ? text.slice(1) : text).split("/"),
      { linked: false, real: "", virtual: "" },
      negate ? matches.excluded : matches.included
    );
  }

  return matches;
}

/** The files the law selects: matched by an include, by no `!` pattern. Open when either match is. */
function selected(plan: TreePlan): Map<string, Reached> {
  const { excluded, included } = matchesOf(plan);
  const files = new Map<string, Reached>();

  for (const [at, reached] of included) {
    const out = excluded.get(at);

    if (reached.child.kind === "file" && out?.open !== false) {
      files.set(at, {
        ...reached,
        open: reached.open === true || out !== undefined,
      });
    }
  }

  return files;
}

function byCodeUnit(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

interface Selection {
  entries: string[];
  issues: string[];
  warnings: string[];
}

/** The files that must load or be issues, and the open ones, which may be either or absent. */
interface SelectionModel {
  entries: Set<string>;
  issues: Set<string>;
  open: Set<string>;
}

function selectionModel(plan: TreePlan): SelectionModel {
  const model: SelectionModel = {
    entries: new Set(),
    issues: new Set(),
    open: new Set(),
  };

  for (const [at, { child, open }] of selected(plan)) {
    if (open === true) {
      model.open.add(PREFIX + at);
    } else if (child.kind === "file") {
      (child.readable ? model.entries : model.issues).add(PREFIX + at);
    }
  }

  return model;
}

/** What the law owes for this load: the decided files, plus each open file the load chose to keep where it put it. */
function owed(model: SelectionModel, observed: Selection): Selection {
  function keep(decided: Set<string>, seen: readonly string[]): string[] {
    return [...decided, ...seen.filter((at) => model.open.has(at))].toSorted(
      byCodeUnit
    );
  }

  const entries = keep(model.entries, observed.entries);
  const issues = keep(model.issues, observed.issues);

  return {
    entries,
    issues,
    warnings: entries.length + issues.length === 0 ? [EMPTY] : [],
  };
}

function isSelection(value: unknown): value is Selection {
  return (
    isObject(value) &&
    "entries" in value &&
    "issues" in value &&
    "warnings" in value &&
    isStrings(value.entries) &&
    isStrings(value.issues) &&
    isStrings(value.warnings)
  );
}

/** Every file path in the tree, through any symlinked folder, as deep as a pattern can reach. */
function everyFile(
  plan: TreePlan,
  at: Walk,
  depth: number,
  found: Map<string, Reached>
): void {
  if (depth === 0) {
    return;
  }

  for (const [name, child] of childrenOf(plan.nodes, at.real)) {
    const linked = at.linked || (child.kind === "folder" && child.linked);
    const virtual = join(at.virtual, name);

    if (child.kind === "file") {
      found.set(virtual, { child, linked });
    } else {
      everyFile(plan, { linked, real: child.real, virtual }, depth - 1, found);
    }
  }
}

function filesOf(plan: TreePlan): Map<string, Reached> {
  const found = new Map<string, Reached>();

  everyFile(plan, { linked: false, real: "", virtual: "" }, MAX_DEPTH, found);

  return found;
}

/** The frontmatter's slug when it is a non-empty string, else the path without its last extension. */
function slugOf(at: string, slug: Slug): string {
  if (slug === "hello" || slug === "a/b") {
    return slug;
  }

  const name = at.slice(at.lastIndexOf("/") + 1);

  return at.slice(0, at.length - name.length + extensionStart(name));
}

function slugModel(plan: TreePlan): Map<string, string> {
  return new Map(
    [...filesOf(plan)].map(([at, { child }]) => [
      PREFIX + at,
      slugOf(at, child.kind === "file" ? child.slug : "none"),
    ])
  );
}

interface Failure {
  threw: string;
}

interface PlacementView {
  entries: string[][];
  issues: string[];
  warnings: string[];
}

/** Everything a load returns that a caller can see, as data. */
interface LoadView {
  entries: {
    body: string | undefined;
    file: string | undefined;
    metadata: Entry["metadata"];
    slug: string;
  }[];
  issues: {
    column: number | undefined;
    file: string | undefined;
    line: number | undefined;
    message: string;
  }[];
  warnings: readonly string[];
}

type Observe = (
  checkpoint: string,
  value: Failure | LoadView | PlacementView | Selection | string[] | string[][]
) => void;

function ignoreWatch(): void {}

// A link to its own folder is ".", since an empty target never resolves.
function linkText(folder: string, at: string, target: string): string {
  return path.relative(path.dirname(at), path.join(folder, target)) || ".";
}

async function place(folder: string, node: TreeNode): Promise<void> {
  const at = path.join(folder, node.path);

  await mkdir(path.dirname(at), { recursive: true });

  if (node.kind === "link") {
    await symlink(linkText(folder, at, node.target), at);

    return;
  }

  await writeFile(at, node.text);
  await utimes(at, MTIME, MTIME);

  if (!node.readable) {
    await chmod(at, 0o000);
  }
}

/** Writes the tree into a fresh project, runs `run`, and removes the project. */
async function withTree(
  nodes: readonly TreeNode[],
  run: (root: string) => Promise<void>
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "tomekit-directory-oracle-"));

  try {
    const folder = path.join(root, FOLDER);

    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, OUTSIDE), OUTSIDE_TEXT);
    await Promise.all(
      nodes.map(async (node) => {
        await place(folder, node);
      })
    );
    await run(root);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

function loaderFor(files: FilesOption) {
  return directory(FOLDER, files === undefined ? {} : { files });
}

/** `rebuilds` marks the context the way a builder that loads again does, which turns on the parse cache. */
async function load(
  root: string,
  loader: ReturnType<typeof loaderFor>,
  rebuilds = false
): Promise<LoadResult<FileInfo>> {
  const context = {
    collection: "posts",
    dev: false,
    root,
    watch: ignoreWatch,
  };

  return await loader.load(
    rebuilds ? Object.assign(context, { [REBUILDS]: true }) : context
  );
}

function failure(cause: unknown): Failure {
  return { threw: cause instanceof Error ? cause.message : String(cause) };
}

function filesIn(result: LoadResult<FileInfo>): string[] {
  return result.entries.map((entry) => entry.file?.path ?? "");
}

function issueFiles(result: LoadResult<FileInfo>): string[] {
  return (result.issues ?? []).map((issue) => issue.file ?? "");
}

async function selectionDriver(
  plan: TreePlan,
  observe: Observe,
  files: FilesOption = plan.files
): Promise<void> {
  await withTree(plan.nodes, async (root) => {
    try {
      const result = await load(root, loaderFor(files));

      // The order law owns the order.
      observe("load", {
        entries: filesIn(result).toSorted(byCodeUnit),
        issues: issueFiles(result).toSorted(byCodeUnit),
        warnings: (result.warnings ?? []).map((warning) =>
          warning.endsWith(EMPTY) ? EMPTY : warning
        ),
      });
    } catch (error) {
      observe("threw", failure(error));
    }
  });
}

function isPairs(value: unknown): value is [string, string][] {
  return (
    Array.isArray(value) &&
    value.every(
      (pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isString)
    )
  );
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function walks(patterns: readonly string[]): boolean {
  return (
    patterns.length > 0 &&
    patterns.every((text) => /^\*\*\/\*\.[\w.-]+$/u.test(text))
  );
}

function hasDot(at: string): boolean {
  return at.split("/").some((name) => name.startsWith("."));
}

function selectionStates(plan: TreePlan): string[] {
  const patterns = patternsOf(plan.files);
  const { excluded, included } = matchesOf(plan);
  const files = selected(plan);
  const globstar = patterns.some((text) => text.startsWith("**"));
  const skipped = [...filesOf(plan)].filter(([at]) => !files.has(at));
  const reached = [...files.values()];
  const states = new Set<string>();

  function when(condition: boolean, state: string): void {
    if (condition) {
      states.add(state);
    }
  }

  when([...files.keys()].some(hasDot), "dot named");
  when(globstar && skipped.some(([at]) => hasDot(at)), "dot left out");
  when(
    patterns.includes("**/.*") &&
      [...filesOf(plan).keys()].some(
        (at) =>
          !included.has(at) &&
          at.slice(at.lastIndexOf("/") + 1).startsWith(".") &&
          ancestors(at).some(hasDot)
      ),
    "dot file in unnamed dot folder"
  );
  when(
    reached.some(({ linked }) => linked),
    "linked named"
  );
  when(globstar && skipped.some(([, { linked }]) => linked), "linked left out");
  when(
    reached.some(
      ({ child }) =>
        child.kind === "file" && child.source === "file" && !child.readable
    ),
    "unreadable"
  );
  when(
    reached.some(
      ({ child }) => child.kind === "file" && child.source === "broken"
    ),
    "broken link"
  );
  when(
    reached.some(
      ({ child }) => child.kind === "file" && child.source === "link"
    ),
    "file link"
  );
  when(
    [...included].some(
      ([at, { child }]) => child.kind === "file" && excluded.has(at)
    ),
    "excluded"
  );
  when(
    [...excluded].some(
      ([at, { child }]) =>
        child.kind === "folder" &&
        [...included.keys()].some((matched) => matched.startsWith(`${at}/`))
    ),
    "exclude names a folder"
  );
  when(
    [...files.keys()].some(
      (at) =>
        hasDot(at) &&
        ancestors(at).some(
          (folder) => excluded.get(folder)?.child.kind === "folder"
        )
    ),
    "dot under excluded folder"
  );
  when(
    patterns.some((text) => text.startsWith("!")) &&
      [...filesOf(plan).keys()].some((at) =>
        at.split("/").some((name) => name.startsWith("!"))
      ),
    "! in a name"
  );
  when(files.size === 0, "empty");
  when(walks(patterns), "walk");
  when(
    [...filesOf(plan).keys()].some((at) => {
      const name = at.slice(at.lastIndexOf("/") + 1);
      const extension = name.slice(extensionStart(name));

      return patterns.some((text) => {
        const ending = text.slice(text.lastIndexOf("*") + 1);

        return (
          ending.startsWith(".") &&
          ending !== extension &&
          ending.toLowerCase() === extension.toLowerCase()
        );
      });
    }),
    "extension case"
  );
  when(
    [...included.values()].some(({ child }) => child.kind === "folder"),
    "folder matched"
  );
  when(plan.files === undefined, "default files");
  when(isString(plan.files), "one pattern");

  return [...states];
}

oracleProperty<SelectionHistory, SelectionModel, TreePlan>({
  calibrations: [
    {
      driver: async (plan, observe) => {
        await selectionDriver(
          plan,
          observe,
          patternsOf(plan.files).filter((text) => !text.startsWith("!"))
        );
      },
      history: { constructed: "excluded" },
      law: LAW_SELECTION,
      name: "ignores ! patterns",
    },
  ],
  check: (_plan, observations, expected) => {
    const [first] = observations;

    if (first?.checkpoint !== "load" || !isSelection(first.value)) {
      return violation(
        first?.checkpoint ?? "load",
        `load did not return: ${JSON.stringify(first?.value)}`,
        LAW_SELECTION
      );
    }

    return (
      differs(
        "load",
        LAW_SELECTION,
        first.value,
        owed(expected, first.value)
      ) ?? pass
    );
  },
  driver: async (plan, observe) => {
    await selectionDriver(plan, observe);
  },
  histories: {
    arbitrary: fc.record({ files: filesArbitrary, tree: treeArbitrary(SLUGS) }),
    constructed: [
      {
        build: (base) => ({
          files: list(".hid/*.md"),
          tree: withNodes(base.tree, [file(".hid", "g.md")]),
        }),
        enters: ["dot named"],
        name: "dot named",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [file(".hid", "g.md")]),
        }),
        enters: ["dot left out"],
        name: "dot left out",
      },
      {
        build: (base) => ({
          files: list("linkdir/*.md"),
          tree: withNodes(
            base.tree,
            [file("sub", "g.md")],
            [link("", "linkdir", "sub")]
          ),
        }),
        enters: ["linked named"],
        name: "linked named",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(
            base.tree,
            [file("sub", "g.md")],
            [link("", "linkdir", "sub")]
          ),
        }),
        enters: ["linked left out"],
        name: "linked left out",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [file("", "a.md", { readable: false })]),
        }),
        enters: ["unreadable"],
        name: "unreadable",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [], [link("", "link.md", "nowhere.md")]),
        }),
        enters: ["broken link"],
        name: "broken link",
      },
      {
        build: (base) => ({
          files: list("**/*.md", "!drafts/**"),
          tree: withNodes(base.tree, [
            file("drafts", "a.md"),
            file("", "g.md"),
          ]),
        }),
        enters: ["excluded"],
        name: "excluded",
      },
      {
        build: (base) => ({
          files: list("**/*.md", "!drafts"),
          tree: withNodes(base.tree, [file("drafts", "a.md")]),
        }),
        enters: ["exclude names a folder"],
        name: "exclude names a folder",
      },
      {
        build: (base) => ({
          files: list("**/.*.md", "!drafts/**"),
          tree: withNodes(base.tree, [file("drafts", ".d.md")]),
        }),
        enters: ["dot under excluded folder"],
        name: "dot under excluded folder",
      },
      {
        build: (base) => ({
          files: list("*.md", "!drafts/**"),
          tree: withNodes(base.tree, [file("!drafts", "a.md")]),
        }),
        enters: ["! in a name"],
        name: "! in a name",
      },
      {
        build: (base) => ({ files: list("**", "!**"), tree: base.tree }),
        enters: ["empty"],
        name: "empty",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [file("", "a.md")]),
        }),
        enters: ["walk"],
        name: "walk",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [file("", "B.Md")]),
        }),
        enters: ["extension case"],
        name: "extension case",
      },
      {
        build: (base) => ({
          files: list("**/.*"),
          tree: withNodes(base.tree, [file("sub/.e", ".d.md")]),
        }),
        enters: ["dot file in unnamed dot folder"],
        name: "dot file in unnamed dot folder",
      },
    ],
    fixedSeeds: SEEDS,
    measured: ["file link", "folder matched", "default files", "one pattern"],
    runs: 40,
    states: [
      "dot named",
      "dot left out",
      "dot file in unnamed dot folder",
      "linked named",
      "linked left out",
      "unreadable",
      "broken link",
      "excluded",
      "exclude names a folder",
      "dot under excluded folder",
      "! in a name",
      "empty",
      "walk",
      "extension case",
    ],
  },
  id: "directory/selection",
  law: {
    authority:
      'apps/docs/content/docs/collections.md, "Files in a directory": `files` globs, `!` leaves out what the others match; directory.test.ts "reports a file it cannot read". Decision by Aayush (GitHub aayushbtw), 2026-12-07: dot-named files and folders, and anything under a symlinked folder, are left out unless a pattern names them; extension matching ignores case on macOS only.',
    limits:
      "Patterns from the segment grammar only (no braces, `?`, classes, extglobs, trailing `/`, `..`). The folder is always a readable `content/posts` inside the root: no folder issues, root folder, folder outside the root, or folder that can be listed but not searched. Only the presence of the empty warning is judged, not its text or file count. Issues for readable files, eg a bad slug, and issue causes are not judged. Data files, unreadable extensions, and the `slug` option are judged by `directory.test.ts`. What a load costs (the walk, the `folder/**` skip) is not judged. POSIX, Node 24.22 or later.",
    statement:
      'For every file tree and pattern list, the entries are exactly the readable files whose path inside the folder matches some include and no `!` pattern, each matched file that can\'t be read is an issue instead, `load` returns, and no match gives the "collection is empty" warning.',
  },
  model: (plan) => selectionModel(plan),
  owns: ["src/directory.ts#directory"],
  reached: (plan) => selectionStates(plan),
  resolve: resolveSelection,
});

interface PlacementPlan {
  first: readonly string[];
  nodes: readonly TreeNode[];
  second: readonly string[];
}

function resolvePlacement(history: PlacementHistory): PlacementPlan {
  const first = history.patterns.map(patternText);

  const excludes = [
    ...first.filter((text) => text.startsWith("!")),
    ...(history.addNoMatch ? [NO_MATCH] : []),
  ];

  const second = first.filter((text) => !text.startsWith("!"));

  for (const [index, text] of excludes.entries()) {
    second.splice((history.moves[index] ?? 0) % (second.length + 1), 0, text);
  }

  return { first, nodes: resolveTree(history.tree), second };
}

async function placementLoad(
  root: string,
  files: readonly string[]
): Promise<Failure | PlacementView> {
  try {
    const result = await load(root, loaderFor(files));
    const quoted = JSON.stringify(files);

    return {
      entries: result.entries.map((entry) => [
        entry.file?.path ?? "",
        entry.slug,
      ]),
      issues: issueFiles(result),
      warnings: (result.warnings ?? []).map((warning) =>
        warning.replace(quoted, "<files>")
      ),
    };
  } catch (error) {
    return failure(error);
  }
}

async function placementDriver(
  plan: PlacementPlan,
  observe: Observe,
  second: readonly string[] = plan.second
): Promise<void> {
  await withTree(plan.nodes, async (root) => {
    observe("first", await placementLoad(root, plan.first));
    observe("second", await placementLoad(root, second));
  });
}

oracleProperty<PlacementHistory, undefined, PlacementPlan>({
  calibrations: [
    {
      driver: async (plan, observe) => {
        await placementDriver(
          plan,
          observe,
          plan.second.filter(
            (text, index) =>
              !text.startsWith("!") ||
              plan.second
                .slice(0, index)
                .some((before) => !before.startsWith("!"))
          )
        );
      },
      history: { constructed: "exclude moved" },
      law: LAW_PLACEMENT,
      name: "a leading ! pattern is ignored",
    },
  ],
  check: (_plan, observations) =>
    differs(
      "second",
      LAW_PLACEMENT,
      observations.find((observation) => observation.checkpoint === "second")
        ?.value,
      observations.find((observation) => observation.checkpoint === "first")
        ?.value
    ) ?? pass,
  driver: async (plan, observe) => {
    await placementDriver(plan, observe);
  },
  histories: {
    arbitrary: fc.record({
      addNoMatch: fc.boolean(),
      moves: fc.array(fc.nat(4), { maxLength: 5 }),
      patterns: fc.array(patternArbitrary, { maxLength: 4, minLength: 1 }),
      tree: treeArbitrary(SLUGS),
    }),
    constructed: [
      {
        build: (base) => ({
          addNoMatch: true,
          moves: [0],
          patterns: [pattern("**/*.md")],
          tree: withNodes(base.tree, [file("", "a.md")]),
        }),
        enters: ["walk and glob"],
        name: "walk and glob",
      },
      {
        build: (base) => ({
          addNoMatch: false,
          moves: [0],
          patterns: [pattern("**/*.md"), pattern("!drafts/**")],
          tree: withNodes(base.tree, [
            file("drafts", "a.md"),
            file("", "g.md"),
          ]),
        }),
        enters: ["exclude moved"],
        name: "exclude moved",
      },
    ],
    fixedSeeds: SEEDS,
    runs: 30,
    states: ["walk and glob", "exclude moved"],
  },
  id: "directory/placement",
  law: {
    authority:
      'apps/docs/content/docs/collections.md, "Files in a directory": a `!` pattern leaves out files the others match, "wherever it sits in the list".',
    limits:
      "Compares two loads of one tree, so it says nothing about which files load: the selection law owns that. The empty warning quotes the list as given, so that quote is taken out before comparing.",
    statement:
      "For every tree and pattern list, moving a `!` pattern anywhere in the list, or adding one that matches nothing, gives the same entries, issues and warnings.",
  },
  model: () => undefined,
  owns: ["src/directory.ts#directory"],
  reached: (plan) => [
    ...(walks(plan.first) && plan.second.includes(NO_MATCH)
      ? ["walk and glob"]
      : []),
    ...(plan.first.some((text) => text.startsWith("!")) &&
    plan.second.join("\0") !== plan.first.join("\0")
      ? ["exclude moved"]
      : []),
  ],
  resolve: resolvePlacement,
});

oracleProperty<SelectionHistory, Map<string, string>, TreePlan>({
  calibrations: [
    {
      corrupt: (trace) =>
        trace.map((observation) =>
          isPairs(observation.value)
            ? {
                ...observation,
                value: observation.value.map(([at]) => [
                  at,
                  at.slice(PREFIX.length),
                ]),
              }
            : observation
        ),
      history: { constructed: "nested" },
      law: LAW_SLUG,
      name: "keeps the extension",
    },
  ],
  check: (_plan, observations, expected) => {
    const observed = observations.find(
      (observation) => observation.checkpoint === "slugs"
    )?.value;

    if (!isPairs(observed)) {
      return violation(
        "slugs",
        `load returned no entries: ${JSON.stringify(observed)}`,
        LAW_SLUG
      );
    }

    return (
      differs(
        "slugs",
        LAW_SLUG,
        observed,
        observed.map(([at]) => [at, expected.get(at) ?? "<no such file>"])
      ) ?? pass
    );
  },
  driver: async (plan, observe) => {
    await withTree(plan.nodes, async (root) => {
      try {
        const result = await load(root, loaderFor(plan.files));

        observe(
          "slugs",
          result.entries.map((entry) => [entry.file?.path ?? "", entry.slug])
        );
      } catch (error) {
        observe("threw", failure(error));
      }
    });
  },
  histories: {
    arbitrary: fc.record({
      files: filesArbitrary,
      tree: treeArbitrary(ALL_SLUGS),
    }),
    constructed: [
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("", "a.md", { slug: "a/b" })]),
        }),
        enters: ["frontmatter slug"],
        name: "frontmatter slug",
      },
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("", "a.md", { slug: "empty" })]),
        }),
        enters: ["empty slug"],
        name: "empty slug",
      },
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("", "a.md", { slug: "number" })]),
        }),
        enters: ["number slug"],
        name: "number slug",
      },
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("", "notes")]),
        }),
        enters: ["no extension"],
        name: "no extension",
      },
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("sub/deep", "a.md")]),
        }),
        enters: ["nested"],
        name: "nested",
      },
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [file("x.md", "notes")]),
        }),
        enters: ["dotted folder"],
        name: "dotted folder",
      },
    ],
    fixedSeeds: SEEDS,
    runs: 30,
    states: [
      "frontmatter slug",
      "empty slug",
      "number slug",
      "no extension",
      "nested",
      "dotted folder",
    ],
  },
  id: "directory/slug",
  law: {
    authority:
      'apps/docs/content/docs/collections.md, "Files in a directory": "The slug is the metadata\'s `slug`, or the file\'s path without the extension"; the `directory` JSDoc: "without the extension, eg `guides/setup`".',
    limits:
      "Judges the slug of each entry `load` returns, not which entries it returns. No dot-named file without a further extension. Frontmatter slugs from a fixed list. Data files and the `slug` option are judged by `directory.test.ts`.",
    statement:
      "For every file, the slug is the frontmatter `slug` when it is a non-empty string, else the path inside the folder with `/` separators and the last extension removed.",
  },
  model: (plan) => slugModel(plan),
  owns: ["src/directory.ts#directory"],
  reached: (plan) => {
    const states = new Set<string>();

    for (const [at, { child }] of selected(plan)) {
      if (child.kind === "file" && child.readable) {
        const name = at.slice(at.lastIndexOf("/") + 1);

        if (child.slug === "a/b" || child.slug === "hello") {
          states.add("frontmatter slug");
        } else if (child.slug === "empty") {
          states.add("empty slug");
        } else if (child.slug === "number") {
          states.add("number slug");
        }

        if (!name.includes(".")) {
          states.add(at.includes(".") ? "dotted folder" : "no extension");
        }

        if (at.split("/").length > 2) {
          states.add("nested");
        }
      }
    }

    return [...states];
  },
  resolve: resolveSelection,
});

oracleProperty<SelectionHistory, undefined, TreePlan>({
  calibrations: [
    {
      corrupt: (trace) =>
        trace.map((observation) =>
          isStrings(observation.value)
            ? { ...observation, value: observation.value.toReversed() }
            : observation
        ),
      history: { constructed: "mixed names" },
      law: LAW_ORDER,
      name: "reversed",
    },
  ],
  check: (_plan, observations) => {
    const observed = observations.find(
      (observation) => observation.checkpoint === "order"
    )?.value;

    if (!isStrings(observed)) {
      return violation(
        "order",
        `load returned no entries: ${JSON.stringify(observed)}`,
        LAW_ORDER
      );
    }

    return (
      differs("order", LAW_ORDER, observed, observed.toSorted(byCodeUnit)) ??
      pass
    );
  },
  driver: async (plan, observe) => {
    await withTree(plan.nodes, async (root) => {
      try {
        observe("order", filesIn(await load(root, loaderFor(plan.files))));
      } catch (error) {
        observe("threw", failure(error));
      }
    });
  },
  histories: {
    arbitrary: fc.record({ files: filesArbitrary, tree: treeArbitrary(SLUGS) }),
    constructed: [
      {
        build: (base) => ({
          files: list("**"),
          tree: withNodes(base.tree, [
            file("sub", "g.md"),
            file("", "über.md"),
            file("", "a.md"),
            file("", "sp ace.md"),
            file("", "B.Md"),
          ]),
        }),
        enters: ["mixed names"],
        name: "mixed names",
      },
      {
        build: (base) => ({
          files: list("**/*.md"),
          tree: withNodes(base.tree, [
            file("sub", "g.md"),
            file("", "über.md"),
            file("sub/deep", "a.md"),
            file("", "a.md"),
          ]),
        }),
        enters: ["walk"],
        name: "walk",
      },
    ],
    fixedSeeds: SEEDS,
    runs: 30,
    states: ["mixed names", "walk"],
  },
  id: "directory/order",
  law: {
    authority:
      'Decision by Aayush (GitHub aayushbtw), 2026-12-07: entries come in file path order, the code-unit (`toSorted()`) order of the path inside the folder, extension included, not a display order. `LoadResult.entries` JSDoc: "In the order `documents()` returns them".',
    limits:
      "Judges the order of the entries `load` returns, not which entries. Names from a fixed list that covers upper case, non-ASCII, spaces and nesting.",
    statement:
      "For every tree, entries come in code-unit order of their path inside the folder, extension included.",
  },
  model: () => undefined,
  owns: ["src/directory.ts#directory"],
  reached: (plan) => {
    const entries = [...selected(plan)].flatMap(([at, { child }]) =>
      child.kind === "file" && child.readable ? [at] : []
    );

    return [
      ...(entries.some((at) => /^[A-Z]/u.test(at)) &&
      entries.some((at) => /[^ -~]/u.test(at)) &&
      entries.some((at) => at.includes("/"))
        ? ["mixed names"]
        : []),
      ...(walks(patternsOf(plan.files)) && entries.length > 1 ? ["walk"] : []),
    ];
  },
  resolve: resolveSelection,
});

type Operation =
  | { from: string; kind: "rename"; to: string }
  | { kind: "delete"; path: string }
  | { kind: "retarget"; path: string; target: string }
  | {
      kind: "write";
      path: string;
      sameSize: boolean;
      text: string;
      unlocks: boolean;
    };

interface ReloadPlan {
  files: FilesOption;
  nodes: readonly TreeNode[];
  operations: readonly Operation[];
}

/** Each step as an operation on the tree it finds. A step with nothing to act on, or a rename onto a taken path, is dropped. */
function resolveReload(history: ReloadHistory): ReloadPlan {
  const names = new Names();
  const nodes = resolveTree(history.tree, names);
  const files = nodes.filter((node) => node.kind === "file");
  const links = nodes.filter((node) => node.kind === "link");
  const operations: Operation[] = [];

  for (const step of history.steps) {
    if (step.kind === "retarget") {
      const target = links[step.link % Math.max(links.length, 1)];

      if (target !== undefined) {
        operations.push({
          kind: "retarget",
          path: target.path,
          target: step.target,
        });
      }
    } else {
      const index = step.file % Math.max(files.length, 1);
      const current = files[index];

      if (current !== undefined) {
        if (step.kind === "write") {
          const text = step.sameSize
            ? swapTitle(current.text)
            : textOf({ frontmatter: true, slug: step.slug, title: step.title });

          operations.push({
            kind: "write",
            path: current.path,
            sameSize: step.sameSize,
            text,
            unlocks: !current.readable,
          });
          files[index] = { ...current, readable: true, text };
        } else if (step.kind === "delete") {
          operations.push({ kind: "delete", path: current.path });
          names.release(current.path);
          files.splice(index, 1);
        } else {
          const to = join(step.folder, step.name);

          if (names.claim(to)) {
            operations.push({ from: current.path, kind: "rename", to });
            names.release(current.path);
            files[index] = { ...current, path: to };
          }
        }
      }
    }
  }

  return { files: optionOf(history.files), nodes, operations };
}

async function apply(folder: string, operation: Operation): Promise<void> {
  switch (operation.kind) {
    case "delete": {
      await unlink(path.join(folder, operation.path));
      break;
    }

    case "rename": {
      await mkdir(path.dirname(path.join(folder, operation.to)), {
        recursive: true,
      });
      await rename(
        path.join(folder, operation.from),
        path.join(folder, operation.to)
      );
      break;
    }

    case "retarget": {
      const at = path.join(folder, operation.path);

      await unlink(at);
      await symlink(linkText(folder, at, operation.target), at);
      break;
    }

    case "write": {
      const at = path.join(folder, operation.path);

      if (operation.unlocks) {
        await chmod(at, 0o644);
      }

      await writeFile(at, operation.text);
      await utimes(at, MTIME, MTIME);
      break;
    }

    default: {
      break;
    }
  }
}

async function reloadLoad(
  root: string,
  loader: ReturnType<typeof loaderFor>,
  rebuilds: boolean
): Promise<Failure | LoadView> {
  try {
    const result = await load(root, loader, rebuilds);

    return {
      entries: result.entries.map(({ body, file: info, metadata, slug }) => ({
        body,
        file: info?.path,
        metadata,
        slug,
      })),
      issues: (result.issues ?? []).map(
        ({ column, file: at, line, message }) => ({
          column,
          file: at,
          line,
          message: isString(message)
            ? message.replaceAll(root, "<root>")
            : message,
        })
      ),
      warnings: result.warnings ?? [],
    };
  } catch (error) {
    return failure(error);
  }
}

async function reloadDriver(
  plan: ReloadPlan,
  observe: Observe,
  { stale = false }: { stale?: boolean } = {}
): Promise<void> {
  await withTree(plan.nodes, async (root) => {
    const folder = path.join(root, FOLDER);
    const loader = loaderFor(plan.files);
    const first = await reloadLoad(root, loader, true);

    async function compare(step: number): Promise<void> {
      const dev = step === 0 ? first : await reloadLoad(root, loader, true);

      observe(`dev ${step}`, stale ? first : dev);
      observe(
        `fresh ${step}`,
        await reloadLoad(root, loaderFor(plan.files), false)
      );
    }

    // Recursive: no-await-in-loop bans the sequential for loop.
    async function run(step: number): Promise<void> {
      await compare(step);

      const operation = plan.operations[step];

      if (operation !== undefined) {
        await apply(folder, operation);
        await run(step + 1);
      }
    }

    await run(0);
  });
}

function reloadCheck(observations: readonly Observation[]): Verdict {
  for (let index = 0; index < observations.length; index += 2) {
    const dev = observations[index];
    const fresh = observations[index + 1];

    const verdict = differs(
      dev?.checkpoint ?? "dev",
      LAW_RELOAD,
      dev?.value,
      fresh?.value
    );

    if (verdict !== undefined) {
      return verdict;
    }
  }

  return pass;
}

oracleProperty<ReloadHistory, undefined, ReloadPlan>({
  calibrations: [
    {
      driver: async (plan, observe) => {
        await reloadDriver(plan, observe, { stale: true });
      },
      history: { constructed: "same-size write" },
      law: LAW_RELOAD,
      name: "never reloads",
    },
  ],
  check: (_plan, observations) => reloadCheck(observations),
  driver: async (plan, observe) => {
    await reloadDriver(plan, observe);
  },
  histories: {
    arbitrary: fc.record({
      files: filesArbitrary,
      steps: fc.array(stepArbitrary, { maxLength: MAX_STEPS }),
      tree: treeArbitrary(ALL_SLUGS),
    }),
    constructed: [
      {
        build: (base) => ({
          files: list("**"),
          steps: [
            {
              file: 0,
              kind: "write",
              sameSize: true,
              slug: "none",
              title: "A",
            },
            ...base.steps.slice(0, MAX_STEPS - 1),
          ],
          tree: withNodes(base.tree, [file("", "a.md")]),
        }),
        enters: ["same-size write"],
        name: "same-size write",
      },
      {
        build: (base) => ({
          files: list("**"),
          steps: [
            { file: 0, kind: "delete" },
            ...base.steps.slice(0, MAX_STEPS - 1),
          ],
          tree: withNodes(base.tree, [file("", "a.md")]),
        }),
        enters: ["delete"],
        name: "delete",
      },
      {
        build: (base) => ({
          files: list("**"),
          steps: [
            { file: 0, folder: "sub/deep", kind: "rename", name: "g.md" },
            ...base.steps.slice(0, MAX_STEPS - 1),
          ],
          tree: withNodes(
            {
              ...base.tree,
              files: base.tree.files.filter(
                (spec) => join(spec.folder, spec.name) !== "sub/deep/g.md"
              ),
            },
            [file("", "a.md")]
          ),
        }),
        enters: ["rename"],
        name: "rename",
      },
      {
        build: (base) => ({
          files: list("**"),
          steps: [
            { kind: "retarget", link: 0, target: OUTSIDE },
            ...base.steps.slice(0, MAX_STEPS - 1),
          ],
          tree: withNodes(
            base.tree,
            [file("", "a.md")],
            [link("", "link.md", "a.md")]
          ),
        }),
        enters: ["retarget"],
        name: "retarget",
      },
      {
        build: (base) => ({
          files: list("**"),
          steps: [
            {
              file: 0,
              kind: "write",
              sameSize: false,
              slug: "hello",
              title: "B",
            },
            ...base.steps.slice(0, MAX_STEPS - 1),
          ],
          tree: withNodes(base.tree, [file("", "a.md", { readable: false })]),
        }),
        enters: ["unreadable then written"],
        name: "unreadable then written",
      },
    ],
    fixedSeeds: SEEDS,
    measured: ["write"],
    runs: 20,
    states: [
      "same-size write",
      "delete",
      "rename",
      "retarget",
      "unreadable then written",
    ],
  },
  id: "directory/dev-reload",
  law: {
    authority:
      'directory.test.ts, "reuses an unchanged file\'s document after another file changes".',
    limits:
      "Compares a rebuilding load with a fresh load after each step, so it says nothing about which files load: the selection law owns that. Steps change files and symlinks, not folders or permissions on their own; a write makes an unreadable file readable. Which files a reload reads again, and whether it reuses an unchanged file's entry, is not judged. A read error that clears while the file's size and times stay the same, eg `EMFILE`, can't be made on a real disk, so whether the parse cache keeps one is not judged.",
    statement:
      "For every sequence of writes, deletes, renames and symlink retargets, a rebuilding load (one loader, its context marked the way a builder that loads again marks it) returns the same entries, issues and warnings as a fresh load.",
  },
  model: () => undefined,
  owns: ["src/directory.ts#directory"],
  reached: (plan) => [
    ...new Set(
      plan.operations.map((operation) => {
        if (operation.kind === "write") {
          if (operation.unlocks) {
            return "unreadable then written";
          }

          return operation.sameSize ? "same-size write" : "write";
        }

        return operation.kind;
      })
    ),
  ],
  resolve: resolveReload,
});
