import { mkdirSync, mkdtempSync, watch, writeFileSync } from "node:fs";
import path from "node:path";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

mkdirSync("test/.tmp", { recursive: true });
const root = mkdtempSync(path.resolve("test/.tmp/fsw-"));
const file = path.join(root, "a.mdx");
writeFileSync(file, "# a\n");

let fired = 0;
const first = watch(file, () => {});
const second = watch(file, () => {
  fired += 1;
});
first.close();
await wait(50);
writeFileSync(file, "# a, edited\n");
await wait(500);
second.close();
console.log(
  `[repro-fswatch] node=${process.version} secondFiredAfterFirstClosed=${fired > 0}`
);
