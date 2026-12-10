import path from "node:path";

import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { FileWatcher, ignored } from "../src/watcher";
import { createProject } from "./project";

describe(FileWatcher, () => {
  it("reports changes, but none from ignored or dot folders", async () => {
    const project = await createProject({
      "content/.cache/a.md": "",
      "content/drafts/a.md": "",
      "content/posts/a.md": "",
    });

    const content = path.join(project.root, "content");
    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([
      { ignore: [path.join(content, "drafts/**")], path: content },
    ]);

    await project.write({
      "content/.cache/a.md": "changed",
      "content/drafts/a.md": "changed",
    });
    await project.write({ "content/posts/a.md": "changed" });

    await expect
      .poll(() => reported)
      .toContain(path.join(content, "posts/a.md"));
    expect(reported.filter((file) => !file.includes("posts"))).toStrictEqual(
      []
    );
  });
});

describe(ignored, () => {
  it("skips a whole folder a folder/** pattern leaves out, so Linux never watches it", () => {
    const patterns = [path.join("/root", "node_modules/**")];

    expect(ignored("/root", "node_modules", patterns)).toBeTruthy();
    expect(
      ignored("/root", path.join("node_modules", "a.md"), patterns)
    ).toBeTruthy();
    expect(ignored("/root", "posts", patterns)).toBeFalsy();
  });

  it("keeps a folder that a pattern without /** names, since it matches only a file", () => {
    expect(
      ignored("/root", "drafts", [path.join("/root", "drafts")])
    ).toBeFalsy();
  });

  it("keeps a folder when a pattern leaves out only some of its files", () => {
    expect(
      ignored("/root", "posts", [path.join("/root", "**/*.draft.md")])
    ).toBeFalsy();
  });
});
