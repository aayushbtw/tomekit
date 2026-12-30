import type { Config, Loader, StandardSchema } from "./index";
import { isFunction, isObject, isString } from "./kind";
import { isPlainObject } from "./value";

const COLLECTION_NAME = /^[A-Za-z][\dA-Za-z_]*$/u;

const RESERVED_WORDS = new Set([
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const GENERATED_MODULE_GLOBALS = new Set([
  "Date",
  "Infinity",
  "JSON",
  "Map",
  "NaN",
  "Object",
  "RegExp",
  "Set",
  "URL",
  "globalThis",
  "undefined",
]);

function takenBy(name: string): string | undefined {
  if (name === "collections") {
    return "the list of every collection uses";
  }

  if (RESERVED_WORDS.has(name)) {
    return "JavaScript reserves";
  }

  return GENERATED_MODULE_GLOBALS.has(name)
    ? `the generated module needs for JavaScript's own \`${name}\``
    : undefined;
}

function nameIssue(name: string): string | undefined {
  if (!COLLECTION_NAME.test(name)) {
    return `collection ${JSON.stringify(name)} has an invalid name. Use letters, digits and "_", starting with a letter, eg "blogPosts".`;
  }

  const taken = takenBy(name);

  return taken === undefined
    ? undefined
    : `collection ${JSON.stringify(name)} can't be imported under that name, which ${taken}. Rename it, eg "${name}Items".`;
}

function isLoader(value: unknown): value is Loader {
  return isObject(value) && "load" in value && isFunction(value.load);
}

function isSchema(value: unknown): value is StandardSchema {
  return isObject(value) && "~standard" in value;
}

function collectionIssues(
  name: string,
  collection: Config["collections"][string]
): string[] {
  const label = `collection ${JSON.stringify(name)}`;

  if (!isObject(collection)) {
    return [
      `${label} must be an object with a \`loader\` and a \`schema\`, got ${String(collection)}.`,
    ];
  }

  const issues: string[] = [];

  if (!isLoader(collection.loader)) {
    issues.push(
      `${label} has no loader. Set one, eg \`loader: directory("content/${name}")\`.`
    );
  }

  if (!isSchema(collection.schema)) {
    issues.push(
      `${label} needs a Standard Schema, eg \`schema: z.object({ title: z.string() })\`.`
    );
  }

  return issues;
}

function isKeyPath(path: string): boolean {
  return path.split(".").every((key) => key !== "");
}

function choicesOf(config: Config): string {
  return Object.keys(config.collections)
    .map((name) => JSON.stringify(name))
    .join(", ");
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

/** Problems with a top-level option keyed by collection name, which TypeScript checks too, for a JavaScript config or a cast. */
function byCollectionIssues<TPaths>(
  config: Config,
  option: "references" | "unique",
  {
    example,
    isPaths,
    pathsIssues,
    expected,
  }: {
    example: string;
    isPaths: (paths: unknown) => paths is TPaths;
    pathsIssues: (at: string, paths: TPaths) => string[];
    expected: string;
  }
): string[] {
  const value: unknown = config[option];

  if (value === undefined) {
    return [];
  }

  if (!isPlainObject(value)) {
    return [
      `${option} must be an object keyed by collection name, eg \`${option}: ${example}\`.`,
    ];
  }

  return Object.entries(value).flatMap(([name, paths]) => {
    const at = `${option}.${name}`;

    if (!Object.hasOwn(config.collections, name)) {
      return [
        `${at}: there is no collection ${JSON.stringify(name)}. Use one of ${choicesOf(config)}.`,
      ];
    }

    return isPaths(paths)
      ? pathsIssues(at, paths)
      : [`${at} must be ${expected}.`];
  });
}

function referenceIssues(config: Config): string[] {
  return byCollectionIssues(config, "references", {
    example: '{ posts: { author: "authors" } }',
    isPaths: isPlainObject,
    pathsIssues: (at, paths) =>
      Object.entries(paths).flatMap(([path, target]) => {
        const key = `${at}[${JSON.stringify(path)}]`;

        if (!isKeyPath(path)) {
          return [
            `${key} is not a key path. Separate keys with ".", eg "sections.author".`,
          ];
        }

        return isString(target) && Object.hasOwn(config.collections, target)
          ? []
          : [
              `${key} must name a collection, got ${JSON.stringify(target)}. Use one of ${choicesOf(config)}.`,
            ];
      }),
    expected:
      'an object from key path to collection name, eg `{ author: "authors" }`',
  });
}

function uniqueIssues(config: Config): string[] {
  return byCollectionIssues(config, "unique", {
    example: '{ posts: ["permalink"] }',
    isPaths: isArray,
    pathsIssues: (at, paths) =>
      paths.flatMap((path, index) =>
        isString(path) && isKeyPath(path)
          ? []
          : [
              `${at}[${index}] is not a key path, got ${JSON.stringify(path)}. Separate keys with ".", eg "links.canonical".`,
            ]
      ),
    expected: 'an array of key paths, eg `["permalink", "links.canonical"]`',
  });
}

/** Problems that stop a config from loading, one message each. Empty when it is valid. */
function configIssues(config: Config): string[] {
  return [
    ...Object.entries(config.collections).flatMap(([name, collection]) => [
      ...[nameIssue(name)].filter((issue) => issue !== undefined),
      ...collectionIssues(name, collection),
    ]),
    ...referenceIssues(config),
    ...uniqueIssues(config),
  ];
}

export { configIssues };
