import { rmSync, watch } from "node:fs";
import type { FSWatcher, WatchListener } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { FileWatcher, ignored } from "../src/watcher";
import { createProject } from "./project";

vi.mock(import("node:fs"), { spy: true });

/** The overload `FileWatcher` calls. `vi.mocked` takes the last one, which has no options. */
type WatchWithOptions = (
  folder: string,
  options: { recursive?: boolean },
  listener: WatchListener<string>
) => FSWatcher;

// Tests write more than once: on macOS, a write made while a watcher starts or stops is never reported.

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
      {
        dotNames: false,
        ignore: [path.join(content, "drafts/**")],
        path: content,
      },
    ]);

    await expect
      .poll(async () => {
        await project.write({
          "content/.cache/a.md": "changed",
          "content/drafts/a.md": "changed",
        });
        await project.write({ "content/posts/a.md": "changed" });

        return reported;
      })
      .toContain(path.join(content, "posts/a.md"));
    // Not "only posts": on macOS, events from creating the project can arrive after `watch` starts.
    expect(
      reported.filter((file) => /\.cache|drafts/u.test(file))
    ).toStrictEqual([]);
  });
});

describe("FileWatcher after its first build", () => {
  it("reports what it watches when a watcher opens or closes, since macOS drops changes made then", async () => {
    const project = await createProject({
      "assets/a.png": "",
      "content/a.md": "",
    });

    const content = {
      dotNames: false,
      ignore: [],
      path: path.join(project.root, "content"),
    };

    const image = {
      dotNames: false,
      ignore: [],
      path: path.join(project.root, "assets/a.png"),
    };

    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([content]);
    // Events from creating the project can still arrive.
    await sleep(300);
    reported.length = 0;

    watcher.watch([content, image]);

    await expect
      .poll(() => reported)
      .toStrictEqual(expect.arrayContaining([content.path, image.path]));

    await sleep(300);
    reported.length = 0;

    watcher.watch([content]);

    await expect.poll(() => reported).toContain(content.path);

    await sleep(300);
    reported.length = 0;

    watcher.watch([content]);
    await sleep(300);

    expect(reported).toStrictEqual([]);
  });
});

describe("FileWatcher after its last recheck in a row", () => {
  it("keeps every watcher open, since a change lost as one closes would never be reported", async () => {
    const project = await createProject({
      "assets/a.png": "",
      "content/a.md": "",
    });

    const content = {
      dotNames: false,
      ignore: [],
      path: path.join(project.root, "content"),
    };

    const image = {
      dotNames: false,
      ignore: [],
      path: path.join(project.root, "assets/a.png"),
    };

    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([content]);
    // Events from creating the project can still arrive.
    await sleep(300);

    for (const targets of [[content, image], [content], [content, image]]) {
      reported.length = 0;
      watcher.watch(targets);

      // oxlint-disable-next-line no-await-in-loop -- Each recheck follows the one before.
      await expect.poll(() => reported).toContain(content.path);
    }

    watcher.watch([content]);
    reported.length = 0;

    await expect
      .poll(async () => {
        await project.write({ "assets/a.png": "changed" });

        return reported;
      })
      .toContain(image.path);
  });
});

describe("FileWatcher as its first build ends", () => {
  it("reports a change, though its watchers just opened", async () => {
    const project = await createProject({ "content/a.md": "" });
    const content = path.join(project.root, "content");
    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([{ dotNames: false, ignore: [], path: content }]);

    // The first call: on Linux, Node then calls `watch` itself for everything in the folder.
    const call = vi
      .mocked<WatchWithOptions>(watch)
      .mock.calls.find(([folder]) => folder === content);

    call?.[2]("change", "b.md");

    await expect.poll(() => reported).toContain(path.join(content, "b.md"));
  });
});

describe("FileWatcher on a folder that is deleted and made again during a build", () => {
  it("still reports its files", async () => {
    const project = await createProject({ "content/a.md": "" });
    const content = path.join(project.root, "content");
    const target = { dotNames: false, ignore: [], path: content };
    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([target]);
    await rm(content, { recursive: true });
    watcher.watch([target], { loading: true });
    await project.write({ "content/a.md": "" });
    watcher.watch([target]);
    await sleep(300);
    reported.length = 0;

    await expect
      .poll(async () => {
        await project.write({ "content/a.md": "changed" });

        return reported;
      })
      .toContain(path.join(content, "a.md"));
  });
});

describe("FileWatcher on a file whose folder is deleted and made again", () => {
  it("still reports the file", async () => {
    const project = await createProject({ "assets/a.png": "" });
    const assets = path.join(project.root, "assets");

    const target = {
      dotNames: false,
      ignore: [],
      path: path.join(assets, "a.png"),
    };

    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    watcher.watch([target]);
    await rm(assets, { recursive: true });
    await mkdir(assets);
    await project.write({ "assets/a.png": "" });
    watcher.watch([target]);
    await sleep(300);
    reported.length = 0;

    await expect
      .poll(async () => {
        await project.write({ "assets/a.png": "changed" });

        return reported;
      })
      .toContain(target.path);
  });
});

describe("FileWatcher on a file whose folder is deleted as it starts watching", () => {
  it("reports the file once it is made again", async () => {
    const project = await createProject({ "assets/a.png": "" });
    const assets = path.join(project.root, "assets");
    const file = path.join(assets, "a.png");
    const reported: string[] = [];

    const watcher = new FileWatcher((files) => {
      reported.push(...files);
    });

    onTestFinished(() => {
      watcher.close();
    });

    vi.mocked(watch).mockImplementationOnce(() => {
      rmSync(assets, { recursive: true });

      throw new Error("ENOENT: no such file or directory, watch");
    });
    watcher.watch([{ dotNames: false, ignore: [], path: file }]);

    await expect
      .poll(async () => {
        await project.write({ "assets/a.png": "" });

        return reported;
      })
      .toContain(file);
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

    watcher.watch([{ dotNames: false, ignore: [], path: posts }]);

    await expect
      .poll(async () => {
        await project.write({ "other/a.md": "changed" });
        await project.write({ "content/posts/a.md": "" });

        return reported;
      })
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

    watcher.watch([{ dotNames: false, ignore: [], path: content }]);

    await expect
      .poll(async () => {
        await project.write({ "content/a.md": "changed" });

        return batches.length;
      })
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
      })
      .toStrictEqual(
        expect.arrayContaining([
          path.join(content, "b.md"),
          path.join(content, "c.md"),
        ])
      );
    expect(overlapped).toBe(false);
  });
});

describe(ignored, () => {
  it("skips a whole folder a folder/** pattern leaves out, so Linux never watches it", () => {
    const target = {
      dotNames: false,
      ignore: [path.join("/root", "node_modules/**")],
      path: "/root",
    };

    expect(ignored(target, "node_modules")).toBe(true);
    expect(ignored(target, path.join("node_modules", "a.md"))).toBe(true);
    expect(ignored(target, "posts")).toBe(false);
  });

  it("keeps a folder that a pattern without /** names, since it matches only a file", () => {
    const ignore = [path.join("/root", "drafts")];

    expect(ignored({ dotNames: false, ignore, path: "/root" }, "drafts")).toBe(
      false
    );
  });

  it("keeps a folder when a pattern leaves out only some of its files", () => {
    const ignore = [path.join("/root", "**/*.draft.md")];

    expect(ignored({ dotNames: false, ignore, path: "/root" }, "posts")).toBe(
      false
    );
  });
});
