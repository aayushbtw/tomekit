/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  DocCodeSpan,
  DocErrorText,
  DocEscapedText,
  DocFencedCode,
  DocLinkTag,
  DocParagraph,
  DocPlainText,
  DocSoftBreak,
  TSDocConfiguration,
  TSDocParser,
  TSDocTagDefinition,
  TSDocTagSyntaxKind,
} from "@microsoft/tsdoc";
import type { DocNode } from "@microsoft/tsdoc";
import { parseSync } from "oxc-parser";
import type {
  ClassElement,
  Function as FunctionNode,
  TSSignature,
} from "oxc-parser";
import type { Entry } from "tomekit";

type ParseResult = ReturnType<typeof parseSync>;

type Statement = ParseResult["program"]["body"][number];

type SourceComment = ParseResult["comments"][number];

type ExportSpecifier = Extract<
  Statement,
  { type: "ExportNamedDeclaration" }
>["specifiers"][number];

type ModuleExportName = ExportSpecifier["exported"];

type Member = ClassElement | TSSignature;

type Kind = "Class" | "Function" | "Interface" | "Type Alias" | "Variable";

interface Span {
  end: number;
  start: number;
}

interface EntryPoint {
  description: string;
  file: string;
  order: number;
  slug: string;
  title: string;
}

interface Import {
  name: string;
  source: string;
}

interface Module {
  code: string;
  comments: readonly SourceComment[];
  declarations: Map<string, Statement[]>;
  /** Exported name to local name. */
  exported: Map<string, string>;
  file: string;
  imports: Map<string, Import>;
  reexports: Map<string, Import>;
}

interface Resolved {
  nodes: Statement[];
  parsed: Module;
}

interface Doc {
  defaultValue: string | undefined;
  examples: string[];
  internal: boolean;
  params: Map<string, string>;
  remarks: string | undefined;
  returns: string | undefined;
  summary: string;
  /** The summary without Markdown, for meta tags. `undefined` when empty. */
  summaryText: string | undefined;
}

interface KindInfo {
  directory: string;
  heading: string;
  kind: Kind;
}

interface Item {
  doc: Doc | undefined;
  entryPoint: EntryPoint;
  kind: KindInfo;
  name: string;
  packageRoot: string;
  resolved: Resolved;
  source: SourceDeclaration;
}

interface MemberGroup {
  category: string;
  heading: string;
  name: string;
  nodes: Member[];
}

interface SourceDeclaration {
  node: Statement;
  parsed: Module;
}

const entryPoints: readonly EntryPoint[] = [
  {
    description: "Config helpers, types and error classes.",
    file: "index.d.mts",
    order: 1,
    slug: "api-tomekit",
    title: "tomekit",
  },
  {
    description: "The typed reading API.",
    file: "content.d.mts",
    order: 2,
    slug: "api-content",
    title: "tomekit/content",
  },
  {
    description: "Imports a document's module body on demand.",
    file: "content-modules.d.mts",
    order: 3,
    slug: "api-content-modules",
    title: "tomekit/content-modules",
  },
  {
    description: "The Vite plugin and its options.",
    file: "vite.d.mts",
    order: 4,
    slug: "api-vite",
    title: "tomekit/vite",
  },
];

// Index page order, matching the reference docs this layout follows.
const kinds: readonly KindInfo[] = [
  { directory: "classes", heading: "Classes", kind: "Class" },
  { directory: "interfaces", heading: "Interfaces", kind: "Interface" },
  { directory: "type-aliases", heading: "Type Aliases", kind: "Type Alias" },
  { directory: "variables", heading: "Variables", kind: "Variable" },
  { directory: "functions", heading: "Functions", kind: "Function" },
];

const nodeKinds = new Map<string, Kind>([
  ["ClassDeclaration", "Class"],
  ["FunctionDeclaration", "Function"],
  ["TSDeclareFunction", "Function"],
  ["TSInterfaceDeclaration", "Interface"],
  ["TSTypeAliasDeclaration", "Type Alias"],
  ["VariableDeclaration", "Variable"],
]);

const memberCategories = ["Constructors", "Properties", "Methods"] as const;

const repository =
  "https://github.com/aayushbtw/tomekit/blob/main/packages/tomekit";

/** tomekit's build, relative to the docs root. */
const DIST = "../../packages/tomekit/dist";

const configuration = new TSDocConfiguration();

// `@default` is not a standard TSDoc tag, so it must be registered to parse as a block.
configuration.addTagDefinition(
  new TSDocTagDefinition({
    syntaxKind: TSDocTagSyntaxKind.BlockTag,
    tagName: "@default",
  })
);

const parser = new TSDocParser(configuration);

const modules = new Map<string, Module>();

/** Export name to its reference page URL, so types in signatures can link to their pages. */
const links = new Map<string, string>();

function exportName(node: ModuleExportName) {
  return node.type === "Identifier" ? node.name : node.value;
}

function declaredName(statement: Statement) {
  switch (statement.type) {
    case "ClassDeclaration":
    case "FunctionDeclaration":
    case "TSDeclareFunction":
    case "TSInterfaceDeclaration":
    case "TSTypeAliasDeclaration": {
      return statement.id?.name;
    }

    case "VariableDeclaration": {
      const [first] = statement.declarations;

      return first?.id.type === "Identifier" ? first.id.name : undefined;
    }

    default: {
      return undefined;
    }
  }
}

function collect(parsed: Module, statement: Statement) {
  if (statement.type === "ImportDeclaration") {
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier") {
        parsed.imports.set(specifier.local.name, {
          name: exportName(specifier.imported),
          source: statement.source.value,
        });
      }
    }

    return;
  }

  if (statement.type === "ExportNamedDeclaration") {
    for (const specifier of statement.specifiers) {
      const exported = exportName(specifier.exported);
      const local = exportName(specifier.local);

      if (statement.source) {
        parsed.reexports.set(exported, {
          name: local,
          source: statement.source.value,
        });
      } else {
        parsed.exported.set(exported, local);
      }
    }

    return;
  }

  const name = declaredName(statement);

  if (name === undefined) {
    return;
  }

  const existing = parsed.declarations.get(name);

  if (existing) {
    existing.push(statement);
  } else {
    parsed.declarations.set(name, [statement]);
  }
}

function loadModule(file: string) {
  const cached = modules.get(file);

  if (cached) {
    return cached;
  }

  const code = readFileSync(file, "utf-8");

  const { comments, program } = parseSync(file, code, {
    lang: file.endsWith(".d.mts") ? "dts" : "ts",
  });

  const parsed: Module = {
    code,
    comments,
    declarations: new Map(),
    exported: new Map(),
    file,
    imports: new Map(),
    reexports: new Map(),
  };

  for (const statement of program.body) {
    collect(parsed, statement);
  }

  modules.set(file, parsed);

  return parsed;
}

function importedFile(from: string, source: string) {
  const target = path.join(path.dirname(from), source);

  return (
    [`${target}.ts`, path.join(target, "index.ts")].find((file) =>
      existsSync(file)
    ) ?? target.replace(/\.mjs$/u, ".d.mts")
  );
}

function resolveExport(file: string, name: string): Resolved | undefined {
  const parsed = loadModule(file);
  const local = parsed.exported.get(name);

  const nodes =
    local === undefined ? undefined : parsed.declarations.get(local);

  if (nodes) {
    return { nodes, parsed };
  }

  const imported =
    local === undefined
      ? parsed.reexports.get(name)
      : parsed.imports.get(local);

  // Only follow the package's own modules; types from other packages (eg `vite`) aren't ours to document.
  if (imported === undefined || !imported.source.startsWith(".")) {
    return undefined;
  }

  return resolveExport(
    importedFile(parsed.file, imported.source),
    imported.name
  );
}

function docComment(parsed: Module, start: number) {
  const comment = parsed.comments.findLast(
    (candidate) =>
      candidate.end <= start &&
      candidate.type === "Block" &&
      candidate.value.startsWith("*")
  );

  if (
    comment === undefined ||
    parsed.code.slice(comment.end, start).trim() !== ""
  ) {
    return undefined;
  }

  return `/*${comment.value}*/`;
}

function withoutComments(parsed: Module, span: Span) {
  const parts: string[] = [];
  let cursor = span.start;

  for (const comment of parsed.comments) {
    if (comment.start >= span.start && comment.end <= span.end) {
      parts.push(parsed.code.slice(cursor, comment.start));
      cursor = comment.end;
    }
  }

  parts.push(parsed.code.slice(cursor, span.end));

  return parts
    .join("")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .join("\n")
    .replace(/^declare /u, "");
}

function linkMarkdown(link: DocLinkTag) {
  if (link.urlDestination !== undefined) {
    return `[${link.linkText ?? link.urlDestination}](${link.urlDestination})`;
  }

  const target =
    link.codeDestination?.memberReferences
      .map((reference) => reference.memberIdentifier?.identifier ?? "")
      .join(".") ?? "";

  return `\`${link.linkText ?? target}\``;
}

function markdown(node: DocNode): string {
  if (node instanceof DocPlainText || node instanceof DocErrorText) {
    return node.text;
  }

  if (node instanceof DocEscapedText) {
    return node.decodedText;
  }

  if (node instanceof DocSoftBreak) {
    return " ";
  }

  if (node instanceof DocCodeSpan) {
    return `\`${node.code}\``;
  }

  if (node instanceof DocLinkTag) {
    return linkMarkdown(node);
  }

  if (node instanceof DocFencedCode) {
    // A glob's `**/` would end the TSDoc comment, so the source writes `**\/`.
    const code = node.code.replaceAll(String.raw`**\/`, "**/");

    return `\n\n\`\`\`${node.language}\n${code}\`\`\`\n\n`;
  }

  const children = node.getChildNodes().map(markdown).join("");

  return node instanceof DocParagraph
    ? `${children.replaceAll(/ +/gu, " ").trim()}\n\n`
    : children;
}

function plainText(node: DocNode): string {
  if (node instanceof DocCodeSpan) {
    return node.code;
  }

  if (node instanceof DocLinkTag) {
    return node.linkText ?? linkMarkdown(node).replaceAll("`", "");
  }

  if (node instanceof DocFencedCode) {
    return "";
  }

  if (
    node instanceof DocPlainText ||
    node instanceof DocErrorText ||
    node instanceof DocEscapedText ||
    node instanceof DocSoftBreak
  ) {
    return markdown(node);
  }

  const children = node.getChildNodes().map(plainText).join("");

  return node instanceof DocParagraph ? `${children} ` : children;
}

function tidy(value: string) {
  return value.replaceAll(/\n{3,}/gu, "\n\n").trim();
}

function parseDoc(comment: string): Doc {
  const { docComment: parsed } = parser.parseString(comment);

  const summaryText = plainText(parsed.summarySection)
    .replaceAll(/\s+/gu, " ")
    .trim();

  const blocks = parsed.customBlocks;

  const defaultBlock = blocks.find(
    (block) => block.blockTag.tagName === "@default"
  );

  return {
    defaultValue:
      defaultBlock === undefined
        ? undefined
        : tidy(markdown(defaultBlock.content)),
    examples: blocks.flatMap((block) =>
      block.blockTag.tagName === "@example"
        ? [tidy(markdown(block.content))]
        : []
    ),
    internal: parsed.modifierTagSet.isInternal(),
    params: new Map(
      parsed.params.blocks.map((block) => [
        block.parameterName,
        tidy(markdown(block.content)),
      ])
    ),
    remarks:
      parsed.remarksBlock === undefined
        ? undefined
        : tidy(markdown(parsed.remarksBlock.content)),
    returns:
      parsed.returnsBlock === undefined
        ? undefined
        : tidy(markdown(parsed.returnsBlock.content)),
    summary: tidy(markdown(parsed.summarySection)),
    summaryText: summaryText === "" ? undefined : summaryText,
  };
}

function inlineCode(value: string) {
  const fence = value.includes("`") ? "``" : "`";

  return `${fence}${value}${fence}`;
}

function codeRun(value: string) {
  const core = value.trim();

  if (core === "") {
    return value === "" ? "" : " ";
  }

  const before = value.startsWith(" ") ? " " : "";
  const after = value.endsWith(" ") ? " " : "";

  return `${before}${inlineCode(core)}${after}`;
}

/** A type as Markdown: code, with the names of documented exports linked to their pages. */
function typeMarkdown(type: string) {
  const parts: string[] = [];
  let plain = "";

  const tokens = type
    .replaceAll(/\s+/gu, " ")
    .split(/(?<name>\b[A-Za-z_]\w*\b)/u);

  for (const [index, token] of tokens.entries()) {
    const link = links.get(token);
    // A name followed by `:` or `?:` is a property key, not a reference to the export.
    const isKey = /^\??\s*:/u.test(tokens[index + 1] ?? "");

    if (link === undefined || isKey) {
      plain += token;
      continue;
    }

    parts.push(codeRun(plain), `[${inlineCode(token)}](${link})`);
    plain = "";
  }

  parts.push(codeRun(plain));

  return parts.join("");
}

function codeBlock(code: string) {
  return `\`\`\`ts\n${code}\n\`\`\``;
}

function defaultMarkdown(value: string) {
  const { errors } = parseSync("default.ts", `(${value})`);

  const isExpression = errors.length === 0;

  return isExpression ? inlineCode(value) : value;
}

function docParts(doc: Doc | undefined) {
  if (doc === undefined) {
    return [];
  }

  return [
    doc.summary,
    doc.remarks ?? "",
    doc.defaultValue === undefined
      ? ""
      : `Default: ${defaultMarkdown(doc.defaultValue)}`,
    ...doc.examples,
  ];
}

function lineOf(parsed: Module, start: number) {
  return parsed.code.slice(0, start).split("\n").length;
}

function definedIn({ packageRoot, source }: Item, start: number) {
  const line = lineOf(source.parsed, start);
  const file = path.relative(packageRoot, source.parsed.file);
  const label = file.replace(/^src\//u, "");

  return `Defined in: [${label}:${line}](${repository}/${file}#L${line})`;
}

function sourceDeclaration(
  entryPoint: EntryPoint,
  name: string,
  packageRoot: string
): SourceDeclaration {
  const entry = path.join("src", entryPoint.file.replace(/\.d\.mts$/u, ".ts"));

  const resolved = resolveExport(path.join(packageRoot, entry), name);
  const node = resolved?.nodes[0];

  if (resolved === undefined || node === undefined) {
    throw new Error(
      `${entryPoint.title} exports ${name}, but its declaration can't be found from ${entry}. Rebuild tomekit if its build is old: vp run tomekit#build. Otherwise teach resolveExport() how ${name} is exported.`
    );
  }

  return { node, parsed: resolved.parsed };
}

function memberBody(node: Statement): readonly Member[] {
  if (
    node.type === "TSInterfaceDeclaration" ||
    node.type === "ClassDeclaration"
  ) {
    return node.body.body;
  }

  return [];
}

function memberName(member: Member) {
  if (
    !("key" in member) ||
    member.computed ||
    member.key.type !== "Identifier"
  ) {
    return undefined;
  }

  return member.key.name;
}

function memberCategory(member: Member) {
  switch (member.type) {
    case "MethodDefinition": {
      return member.kind === "constructor" ? "Constructors" : "Methods";
    }

    case "TSMethodSignature": {
      return "Methods";
    }

    case "PropertyDefinition":
    case "TSPropertySignature": {
      return "Properties";
    }

    default: {
      return undefined;
    }
  }
}

function memberHeading(member: Member, name: string, category: string) {
  if (category === "Constructors") {
    return "Constructor";
  }

  if (category === "Methods") {
    return `${name}()`;
  }

  return "optional" in member && member.optional === true ? `${name}?` : name;
}

function memberGroups(node: Statement) {
  const groups: MemberGroup[] = [];

  for (const member of memberBody(node)) {
    const name = memberName(member);
    const category = memberCategory(member);

    if (name === undefined || category === undefined) {
      continue;
    }

    const last = groups.at(-1);

    // Overloads sit next to each other and share one heading.
    if (last?.name === name && last.category === category) {
      last.nodes.push(member);
    } else {
      groups.push({
        category,
        heading: memberHeading(member, name, category),
        name,
        nodes: [member],
      });
    }
  }

  return groups;
}

function memberSection(item: Item, group: MemberGroup) {
  const { parsed } = item.resolved;
  const parts = [`### ${group.heading}`];

  const sourceMembers = memberBody(item.source.node).filter(
    (member) => memberName(member) === group.name
  );

  for (const [index, node] of group.nodes.entries()) {
    const sourceMember = sourceMembers[index];
    const comment = docComment(parsed, node.start);

    parts.push(
      codeBlock(withoutComments(parsed, node)),
      sourceMember === undefined ? "" : definedIn(item, sourceMember.start),
      ...docParts(comment === undefined ? undefined : parseDoc(comment))
    );
  }

  return parts.filter((part) => part !== "").join("\n\n");
}

function memberSections(item: Item) {
  const [first] = item.resolved.nodes;
  const groups = first === undefined ? [] : memberGroups(first);

  return memberCategories.flatMap((category) => {
    const sections = groups.flatMap((group) =>
      group.category === category ? [memberSection(item, group)] : []
    );

    return sections.length === 0
      ? []
      : [`## ${category}`, sections.join("\n\n***\n\n")];
  });
}

function parameterSections(item: Item, node: FunctionNode) {
  if (node.params.length === 0) {
    return [];
  }

  const { parsed } = item.resolved;
  const sections = ["## Parameters"];

  for (const param of node.params) {
    const annotation =
      "typeAnnotation" in param ? param.typeAnnotation : undefined;

    const binding = parsed.code
      .slice(param.start, annotation ? annotation.start : param.end)
      .trim();

    const name = binding.replace(/\?$/u, "");

    sections.push(
      `### ${binding}`,
      annotation
        ? typeMarkdown(withoutComments(parsed, annotation.typeAnnotation))
        : "",
      item.doc?.params.get(name) ?? ""
    );
  }

  return sections;
}

function returnsSection(item: Item, node: FunctionNode) {
  if (!node.returnType) {
    return [];
  }

  return [
    "## Returns",
    typeMarkdown(
      withoutComments(item.resolved.parsed, node.returnType.typeAnnotation)
    ),
    item.doc?.returns ?? "",
  ];
}

function extendsSection(node: Statement) {
  if (
    node.type !== "ClassDeclaration" ||
    node.superClass?.type !== "Identifier"
  ) {
    return [];
  }

  return ["## Extends", `- ${typeMarkdown(node.superClass.name)}`];
}

function url(item: Item) {
  return `/${item.entryPoint.slug}/${item.kind.directory}/${item.name}`;
}

function itemPage(item: Item) {
  const { doc, kind, resolved } = item;
  const [first] = resolved.nodes;

  // Like the reference docs: classes and interfaces show each member's signature instead of one block.
  const signature =
    kind.kind === "Class" || kind.kind === "Interface"
      ? ""
      : codeBlock(
          resolved.nodes
            .map((node) => withoutComments(resolved.parsed, node))
            .join("\n")
        );

  const parts = [
    signature,
    definedIn(item, item.source.node.start),
    doc?.summary ?? "",
    doc?.remarks ?? "",
    ...(first === undefined ? [] : extendsSection(first)),
    ...(first?.type === "TSDeclareFunction"
      ? [...parameterSections(item, first), ...returnsSection(item, first)]
      : []),
    ...(doc === undefined || doc.examples.length === 0
      ? []
      : ["## Example", ...doc.examples]),
    ...memberSections(item),
  ];

  return `${parts.filter((part) => part !== "").join("\n\n")}\n`;
}

function indexPage(entryPoint: EntryPoint, items: readonly Item[]) {
  const groups = kinds.flatMap((kind) => {
    const lines = items.flatMap((item) =>
      item.entryPoint === entryPoint && item.kind === kind
        ? [`- [${item.name}](${url(item)})`]
        : []
    );

    return lines.length === 0 ? [] : [`## ${kind.heading}`, lines.join("\n")];
  });

  return `${groups.join("\n\n")}\n`;
}

function collectItems(entryPoint: EntryPoint, packageRoot: string): Item[] {
  const file = path.join(packageRoot, "dist", entryPoint.file);

  const { exported, reexports } = loadModule(file);

  return [...exported.keys(), ...reexports.keys()].flatMap((name) => {
    const resolved = resolveExport(file, name);
    const first = resolved?.nodes[0];

    const kind = kinds.find(
      (info) => first !== undefined && info.kind === nodeKinds.get(first.type)
    );

    if (resolved === undefined || first === undefined || kind === undefined) {
      return [];
    }

    const comment = docComment(resolved.parsed, first.start);
    const doc = comment === undefined ? undefined : parseDoc(comment);

    if (doc?.internal === true) {
      return [];
    }

    const source = sourceDeclaration(entryPoint, name, packageRoot);

    return [{ doc, entryPoint, kind, name, packageRoot, resolved, source }];
  });
}

interface ApiReference {
  /** One page per entry point, for the `docs` collection. */
  index: Entry[];
  /** One page per export, for the `reference` collection. */
  items: Entry[];
}

/** The API reference pages, read from tomekit's build. Rereads the build on every call. */
function apiReference(root: string): ApiReference {
  const dist = path.resolve(root, DIST);

  if (!existsSync(dist)) {
    throw new Error(
      `${dist} does not exist. Build tomekit first: vp run tomekit#build`
    );
  }

  modules.clear();
  links.clear();

  const items = entryPoints
    .flatMap((entryPoint) => collectItems(entryPoint, path.dirname(dist)))
    .toSorted((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    if (!links.has(item.name)) {
      links.set(item.name, url(item));
    }
  }

  return {
    index: entryPoints.map((entryPoint) => ({
      body: indexPage(entryPoint, items),
      metadata: {
        description: entryPoint.description,
        order: entryPoint.order,
        section: "API",
        title: entryPoint.title,
      },
      slug: entryPoint.slug,
    })),
    items: items.map((item) => ({
      body: itemPage(item),
      metadata: {
        description: item.doc?.summaryText,
        kind: item.kind.kind,
        name: item.name,
      },
      slug: `${item.entryPoint.slug}/${item.kind.directory}/${item.name}`,
    })),
  };
}

/** The build files the pages come from, for a loader's `watch`. */
const apiReferenceWatch = `${DIST}/*.d.mts`;

export { apiReference, apiReferenceWatch };
