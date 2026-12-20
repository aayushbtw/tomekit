import type { RegisterHooksOptions } from "node:module";
import { pathToFileURL } from "node:url";

/**
 * Node module hooks that send every import of a stub, eg `tomekit/content`,
 * to its generated module, and give each image the generated module imports
 * its absolute path, as Bun does. They match the resolved URL, not the
 * specifier, since a bundled `vite.config.ts` imports the stub by its file URL.
 *
 * @param generated - The generated module's URL, keyed by its stub's URL.
 * @param images - Absolute paths of the images the generated module imports.
 */
function contentHooks(
  generated: ReadonlyMap<string, string>,
  images: readonly string[]
): RegisterHooksOptions {
  const imageFiles = new Map(
    images.map((image) => [pathToFileURL(image).href, image])
  );

  return {
    load(url, context, nextLoad) {
      const image = imageFiles.get(url);

      return image === undefined
        ? nextLoad(url, context)
        : {
            format: "module",
            shortCircuit: true,
            source: `export default ${JSON.stringify(image)};`,
          };
    },

    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      const url = generated.get(resolved.url);

      return url === undefined
        ? resolved
        : { format: "module", shortCircuit: true, url };
    },
  };
}

export { contentHooks };
