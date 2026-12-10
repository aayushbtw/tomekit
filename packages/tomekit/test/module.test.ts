import { describe, expect, it } from "vite-plus/test";

import { InvalidModuleExtensionError } from "../src/errors";
import { textModule } from "../src/module";

describe(textModule, () => {
  it("rejects an extension that can't name a file", () => {
    for (const extension of [".mdx", "", "a/b", "mdx "]) {
      expect(() => textModule("A", extension)).toThrow(
        new InvalidModuleExtensionError(extension)
      );
    }
  });
});
