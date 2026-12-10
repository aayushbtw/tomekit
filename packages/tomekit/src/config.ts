import type { Config, Loader } from "./index";
import { isFunction, isString } from "./kind";
import { isPlainObject } from "./value";

const COLLECTION_NAME = /^[A-Za-z][\dA-Za-z_]*$/u;

/** Words a collection can't be named, since each collection is exported under its name: reserved words, and the `collections` export. */
const TAKEN_NAMES = new Set([
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "collections",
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

function nameIssue(name: string): string | undefined {
  if (!COLLECTION_NAME.test(name)) {
    return `collection ${JSON.stringify(name)} has an invalid name. Use letters, digits and "_", starting with a letter, eg "blogPosts".`;
  }

  if (TAKEN_NAMES.has(name)) {
    return `collection ${JSON.stringify(name)} can't be imported under that name${name === "collections" ? ", which the list of every collection uses" : ", which JavaScript reserves"}. Rename it, eg "${name}Items".`;
  }

  return undefined;
}

// A JavaScript config, or one written before loaders, can leave `loader` out.
function isLoader(value: unknown): value is Loader {
  return isPlainObject(value) && "load" in value && isFunction(value.load);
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
    /** The option's value in a valid config, eg `{ posts: ["permalink"] }`. */
    example: string;
    isPaths: (paths: unknown) => paths is TPaths;
    /** Problems with one collection's value, where `at` is eg `unique.posts`. */
    pathsIssues: (at: string, paths: TPaths) => string[];
    /** What one collection's value must be, eg `an array of key paths`. */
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
      ...(isLoader(collection.loader)
        ? []
        : [
            `collection ${JSON.stringify(name)} has no loader. Set one, eg \`loader: directory("content/${name}")\`.`,
          ]),
    ]),
    ...referenceIssues(config),
    ...uniqueIssues(config),
  ];
}

export { configIssues };
