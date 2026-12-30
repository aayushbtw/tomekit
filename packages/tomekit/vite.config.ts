import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    // Shipped as dist/AGENTS.md; kept out of the package root so agents working on tomekit itself don't load it.
    copy: [
      { from: "agent-guide.md", rename: "AGENTS.md" },
      "src/markdown.wasm",
    ],
    // js-yaml and image-size are bundled so tomekit installs with no dependencies; anything else bundled by accident fails the build.
    deps: { onlyBundle: ["image-size", "js-yaml"], resolveDepSubpath: true },
    dts: true,
    entry: [
      "src/bin.ts",
      "src/content.ts",
      "src/content-modules.ts",
      "src/index.ts",
      "src/markdown.ts",
      "src/register.ts",
      "src/vite.ts",
    ],
    platform: "node",
  },
  test: {
    coverage: { include: ["src/**"] },
    expect: { poll: { timeout: 5000 } },
    // Leaves out the tests `@tanstack/oracles` adds to compare two runs of its driver. The laws already judge every run.
    testNamePattern: /^(?!.*\bdeterminism: )/u,
    testTimeout: 20_000,
  },
});
