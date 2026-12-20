import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { FileWatcher, ignored } from "../src/watcher";
import { createProject } from "./project";

// Tests write more than once: on macOS, a write made while a watcher starts or stops is never reported.
const WAIT = { timeout: 4000 };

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

    await expect
      .poll(async () => {
        await project.write({
          "content/.cache/a.md": "changed",
          "content/drafts/a.md": "changed",
        });
        await project.write({ "content/posts/a.md": "changed" });

        return reported;
      }, WAIT)
      .toContain(path.join(content, "posts/a.md"));
    // Not "only posts": on macOS, events from creating the project can arrive after `watch` starts.
    expect(
      reported.filter((file) => /\.cache|drafts/u.test(file))
    ).toStrictEqual([]);
  });
});

describe("FileWatcher on a path that doesn't exist yet", () => {
  it("reports what is created on the way to it, and nothing beside it", async () => {
    const project = await createProject({ "other/a.md": "" });
    const posts = path.join(project.root, "content/posts");
    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([{ ignore: [], path: posts }]);

    await expect
      .poll(async () => {
        await project.write({ "other/a.md": "changed" });
        await project.write({ "content/posts/a.md": "" });

        return reported;
      }, WAIT)
      .toContain(path.join(posts, "a.md"));
    expect(
      reported.filter((file) => file.includes(`${path.sep}other`))
    ).toStrictEqual([]);
  });
});

describe("FileWatcher's onChange", () => {
  it("never overlaps, and gets the changes made while it ran in one batch", async () => {
    const project = await createProject({ "content/a.md": "" });
    const content = path.join(project.root, "content");
    const batches: string[][] = [];
    let running = 0;
    let overlapped = false;
    let open: (() => void) | undefined;

    // oxlint-disable-next-line promise/avoid-new -- `Promise.withResolvers` needs lib ES2024, and the package targets ES2023.
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });

    const watcher = new FileWatcher(async (files) => {
      running += 1;
      overlapped ||= running > 1;
      batches.push([...files]);
      await gate;
      running -= 1;
    });

    onTestFinished(() => {
      open?.();
      watcher.close();
    });

    watcher.watch([{ ignore: [], path: content }]);

    await expect
      .poll(async () => {
        await project.write({ "content/a.md": "changed" });

        return batches.length;
      }, WAIT)
      .toBe(1);

    await project.write({ "content/b.md": "", "content/c.md": "" });
    await sleep(100);
    await project.write({ "content/b.md": "", "content/c.md": "" });
    await sleep(100);
    await project.write({ "content/b.md": "", "content/c.md": "" });
    await sleep(100);

    expect(batches).toHaveLength(1);

    open?.();

    await expect
      .poll(async () => {
        await project.write({ "content/b.md": "", "content/c.md": "" });

        return batches.slice(1).flat();
      }, WAIT)
      .toStrictEqual(
        expect.arrayContaining([
          path.join(content, "b.md"),
          path.join(content, "c.md"),
        ])
      );
    expect(overlapped).toBe(false);
  }, 15_000);
});

describe(ignored, () => {
  it("skips a whole folder a folder/** pattern leaves out, so Linux never watches it", () => {
    const patterns = [path.join("/root", "node_modules/**")];

    expect(ignored("/root", "node_modules", patterns)).toBe(true);
    expect(ignored("/root", path.join("node_modules", "a.md"), patterns)).toBe(
      true
    );
    expect(ignored("/root", "posts", patterns)).toBe(false);
  });

  it("keeps a folder that a pattern without /** names, since it matches only a file", () => {
    expect(ignored("/root", "drafts", [path.join("/root", "drafts")])).toBe(
      false
    );
  });

  it("keeps a folder when a pattern leaves out only some of its files", () => {
    expect(
      ignored("/root", "posts", [path.join("/root", "**/*.draft.md")])
    ).toBe(false);
  });
});
