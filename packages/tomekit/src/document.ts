import { hash } from "node:crypto";
import path from "node:path";

import {
  TransformMetadataError,
  TransformResultError,
  UnknownTransformFieldError,
} from "./errors";
import { GENERATED_MODULES, valueModuleSource } from "./generate";
import type { Source, TransformResult } from "./index";
import { isFileModule, moduleSourceOf } from "./module";
import type { FileModule } from "./module";
import type { Locate } from "./parse";
import type { Skipped } from "./skipped";
import { assertContentValue, isPlainObject } from "./value";
import type { ContentValue } from "./value";

const RESULT_FIELDS = new Set(["body", "metadata"]);

/** Checks what `transform` returned: an object with only `metadata` and/or `body`, and `metadata` an object. */
function assertTransformResult(
  result: unknown
): asserts result is TransformResult {
  if (!isPlainObject(result)) {
    throw new TransformResultError();
  }

  const unknownField = Object.keys(result).find(
    (field) => !RESULT_FIELDS.has(field)
  );

  if (unknownField !== undefined) {
    throw new UnknownTransformFieldError(unknownField);
  }

  if ("metadata" in result && !isPlainObject(result.metadata)) {
    throw new TransformMetadataError();
  }
}

/** A built document, and the file its body points at when the body is a module. */
interface BuildResult {
  document: ContentValue;
  /** The images a generated module imports, relative to the root. */
  moduleImages: readonly string[];
  moduleText: string | undefined;
  /** Relative to the project root. */
  module: string | undefined;
}

function moduleKey(root: string, file: string): string {
  return path
    .relative(root, path.resolve(root, file))
    .split(path.sep)
    .join("/");
}

function generatedPath(
  collection: string,
  slug: string,
  extension: string
): string {
  const readable = slug.replaceAll(/[^\w-]/gu, "_").slice(0, 64);
  // Keeps slugs apart that `readable` merges, or that differ only in case on a case-insensitive file system.
  const id = hash("sha1", `${collection}/${slug}`, "hex").slice(0, 12);

  return `${GENERATED_MODULES}/${collection}/${readable}.${id}.${extension}`;
}

function moduleOf(
  body: FileModule,
  { collection, root, slug }: { collection: string; root: string; slug: string }
): Pick<BuildResult, "moduleImages" | "moduleText" | "module"> {
  const source = moduleSourceOf(body);

  switch (source.kind) {
    case "file": {
      return {
        moduleImages: [],
        moduleText: undefined,
        module: moduleKey(root, source.path),
      };
    }

    case "text": {
      return {
        moduleImages: [],
        moduleText: source.text,
        module: generatedPath(collection, slug, source.extension),
      };
    }

    case "value": {
      const { value } = source;
      assertContentValue(value, ["body"]);
      const module = generatedPath(collection, slug, "js");
      const { images, text } = valueModuleSource(value, module);

      return { moduleImages: images, moduleText: text, module };
    }

    default: {
      return source satisfies never;
    }
  }
}

/**
 * The document a source becomes once `transform` returned `result`: its
 * `metadata` and `body` replace the source's, and the rest stays. A module
 * body becomes its path.
 */
function buildDocument(
  source: Source<object>,
  result: TransformResult,
  { collection, root }: { collection: string; root: string }
): BuildResult {
  const body = "body" in result ? result.body : source.body;

  const { moduleImages, moduleText, module } = isFileModule(body)
    ? moduleOf(body, { collection, root, slug: source.slug })
    : { moduleImages: [], moduleText: undefined, module: undefined };

  const document = {
    body: module ?? body,
    file: source.file,
    metadata: "metadata" in result ? result.metadata : source.metadata,
    slug: source.slug,
  };

  assertContentValue(document);

  return { document, moduleImages, moduleText, module };
}

/** A document a collection kept, as the checks across documents read it. */
interface LoadedDocument {
  /** Relative to the root, or `undefined` when the loader gave no file. */
  file: string | undefined;
  locate: Locate | undefined;
  output: ContentValue | Skipped;
  slug: string;
}

interface LoadedCollection {
  documents: readonly LoadedDocument[];
  name: string;
}

export {
  assertTransformResult,
  buildDocument,
  type BuildResult,
  type LoadedCollection,
  type LoadedDocument,
  moduleKey,
};
