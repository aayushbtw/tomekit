import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createServer } from "vite";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function serve(root) {
  const server = await createServer({
    configFile: false,
    logLevel: "silent",
    root,
    server: { hmr: false, middlewareMode: true },
  });
  if (!server.watcher._readyEmitted) {
    await new Promise((r) => server.watcher.once("ready", r));
  }
  return server;
}

async function trial(closeFirst) {
  mkdirSync("test/.tmp", { recursive: true });
  const root = mkdtempSync(path.resolve("test/.tmp/repro-"));
  const file = path.join(root, "content", "a.mdx");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "# a\n");
  if (closeFirst) {
    const first = await serve(root);
    await first.close();
  }
  const second = await serve(root);
  let seen = false;
  second.watcher.on("change", () => {
    seen = true;
  });
  await wait(50);
  writeFileSync(file, "# a, edited\n");
  await wait(1500);
  await second.close();
  return seen;
}

for (const closeFirst of [false, true]) {
  const results = [];
  for (let i = 0; i < 5; i++) results.push(await trial(closeFirst));
  console.log(
    `[repro] node=${process.version} closeFirst=${closeFirst} seen=${results.filter(Boolean).length}/5`
  );
}
