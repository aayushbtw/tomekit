import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { writeDevDocuments } from "../src/dev-documents";
import { createProject } from "./project";

describe(writeDevDocuments, () => {
  it("deletes the documents of processes that stopped, and no others", async () => {
    const { pid } = spawnSync(process.execPath, ["--version"]);
    const stopped = `${pid}-${randomUUID()}`;
    const running = `${process.ppid}-${randomUUID()}`;
    const own = `${process.pid}-${randomUUID()}`;

    const { root } = await createProject({
      [`${running}/posts.json`]: "",
      [`${stopped}/posts.json`]: "",
    });

    writeDevDocuments(
      path.join(root, own),
      [{ name: "posts", serialized: [{ json: "{}" }] }],
      undefined
    );

    const folders = await readdir(root);

    expect(folders.toSorted()).toStrictEqual([own, running].toSorted());
  });
});
