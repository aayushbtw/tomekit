import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    // Not package.json scripts: the root config caches those, and a cache hit replays old timings.
    tasks: {
      bench: { cache: false, command: "node src/run.ts" },
      compare: { cache: false, command: "node src/compare.ts" },
      profile: { cache: false, command: "node src/profile.ts" },
      typecheck: { cache: false, command: "node src/typecheck.ts" },
    },
  },
});
