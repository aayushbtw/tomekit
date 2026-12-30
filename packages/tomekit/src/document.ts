import { hash } from "node:crypto";
import path from "node:path";

import type { BodyStore } from "./body-store";
import {
  TransformMetadataError,
  TransformResultError,
  UnknownTransformFieldError,
} from "./errors";
import { GENERATED_MODULES, valueModuleSource } from "./generate";
import type { Source, TransformResult } from "./index";
import { isString } from "./kind";
import { isFileModule, moduleSourceOf } from "./module";
import type { FileModule } from "./module";
import type { Locate } from "./parse";
import { serializeDocument } from "./serialize";
import type { JsonDocument, SerializedDocument } from "./serialize";
import { assertContentValue, isFields, isPlainObject } from "./value";
import type { ContentValue } from "./value";

type DocumentContents =
  | { metadata: ContentValue; serialized: JsonDocument }
  | {
      metadata: ContentValue;
      serialized: Exclude<SerializedDocument, JsonDocument>;
      value: ContentValue;
    };

const RESULT_FIELDS = new Set(["body", "metadata"]);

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

function documentMetadata(document: ContentValue): ContentValue {
  return isFields(document) ? document.metadata : undefined;
}

/** With a `store`, the body goes there when JSON holds the rest of the document. */
function documentContents(
  document: ContentValue,
  store?: BodyStore
): DocumentContents {
  const metadata = documentMetadata(document);

  if (store !== undefined && isFields(document)) {
    const { body } = document;

    // UTF-8 can't hold half of a surrogate pair.
    if (isString(body) && body.isWellFormed()) {
      const rest = serializeDocument({ ...document, body: null });

      if ("json" in rest) {
        return { metadata, serialized: { ...rest, body: store.add(body) } };
      }
    }
  }

  const serialized = serializeDocument(document);

  return "json" in serialized
    ? { metadata, serialized }
    : { metadata, serialized, value: document };
}

interface LoadedDocument {
  /** Relative to the root, or `undefined` when the loader gave no file. */
  file: string | undefined;
  locate: Locate | undefined;
  metadata: ContentValue;
  slug: string;
}

interface LoadedCollection {
  documents: readonly LoadedDocument[];
  name: string;
}

export {
  assertTransformResult,
  buildDocument,
  documentContents,
  type DocumentContents,
  documentMetadata,
  type LoadedCollection,
  type LoadedDocument,
  moduleKey,
};
