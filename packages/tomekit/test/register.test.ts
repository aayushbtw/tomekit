import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vite-plus/test";

import { createProject, SOURCE } from "./project";

const SRC = path.dirname(SOURCE);

const REGISTER = pathToFileURL(path.join(SRC, "register.ts")).href;

// Lets Node run src without a built dist: adds the `.ts` its extensionless imports leave out, and sends `tomekit/content*` to src's stubs.
const SOURCE_HOOKS = `
import { registerHooks } from "node:module";

const src = ${JSON.stringify(`${pathToFileURL(SRC).href}/`)};
const stubs = {
  "tomekit/content": "content.ts",
  "tomekit/content-modules": "content-modules.ts",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier in stubs) {
      return { shortCircuit: true, url: new URL(stubs[specifier], src).href };
    }
    if (!specifier.startsWith(".") || !context.parentURL?.startsWith(src)) {
      return nextResolve(specifier, context);
    }
    try {
      return nextResolve(specifier + ".ts", context);
    } catch {
      return nextResolve(specifier + "/index.ts", context);
    }
  },
});
`;

const config = `
import { z } from "zod";
import { defineConfig, directory } from ${JSON.stringify(SOURCE)};

export default defineConfig({
  collections: {
    posts: {
      loader: directory("content/posts"),
      schema: z.strictObject({ title: z.string() }),
    },
  },
});
`;

const script = `
import { posts } from "tomekit/content";

console.log(posts.documents().map((post) => post.metadata.title).join(","));
`;

const HELLO = "---\ntitle: Hello\n---\n";

function register(cwd: string, env: Record<string, string>): string {
  return execFileSync(
    process.execPath,
    ["--import", "./hooks.mjs", "--import", REGISTER, "scripts/titles.ts"],
    { cwd, encoding: "utf-8", env: { ...process.env, ...env } }
  ).trim();
}

describe("tomekit/register", () => {
  it("builds the project in TOMEKIT_ROOT, relative to the current folder", async () => {
    const project = await createProject({
      "apps/web/content/posts/hello.md": HELLO,
      "apps/web/tomekit.config.ts": config,
      "hooks.mjs": SOURCE_HOOKS,
      "scripts/titles.ts": script,
    });

    expect(register(project.root, { TOMEKIT_ROOT: "apps/web" })).toBe("Hello");
  });

  it("reads the config in TOMEKIT_CONFIG, relative to the root", async () => {
    const project = await createProject({
      "apps/web/content.config.ts": config,
      "apps/web/content/posts/hello.md": HELLO,
      "hooks.mjs": SOURCE_HOOKS,
      "scripts/titles.ts": script,
    });

    expect(
      register(project.root, {
        TOMEKIT_CONFIG: "content.config.ts",
        TOMEKIT_ROOT: "apps/web",
      })
    ).toBe("Hello");
  });
});
