// @vitest-environment node
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { playbackMedia } from "./preview.mjs";

let root;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-proxies-")));
  await fs.mkdir(path.join(root, "media"));
  await fs.mkdir(path.join(root, ".clawcut/tmp"), { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

async function inside(folder, name) {
  const file = path.join(folder, name);
  if (!file.startsWith(folder + path.sep) || (await fs.realpath(file)) !== file) {
    throw Error("Unsafe project path");
  }
  return file;
}
const at = (...names) => path.join(root, ...names);
const source = (name, text) => fs.writeFile(at("media", name), text);
const cached = () => fs.readdir(at(".clawcut/proxies"));
const names = async () => (await cached()).map((name) => name.slice(0, 5)).toSorted();
async function age(name, seconds) {
  const file = (await cached()).find((entry) => entry.startsWith(name));
  await fs.utimes(at(".clawcut/proxies", file), seconds, seconds);
}
const scratch = () => fs.readdir(at(".clawcut/tmp"));

// Stands in for the media worker, which renames a finished file into tmp.
function converter() {
  return vi.fn(async (relative) => {
    const name = randomUUID().replaceAll("-", "") + ".mp4";
    const text = "converted " + (await fs.readFile(at(relative), "utf8"));
    await fs.writeFile(at(".clawcut/tmp", name), text);
    return name;
  });
}
function open(convert, limit) {
  const media = playbackMedia(root, inside, convert, limit);
  return {
    close: () => media.close(),
    async play(name, range) {
      const headers = range ? { Range: range } : {};
      const response = await media.respond("proxy/" + name, new Request("cut://p/", { headers }));
      return response.ok ? response.text() : response.status;
    },
  };
}
async function playOnce(convert, name, limit) {
  const project = open(convert, limit);
  try {
    return await project.play(name);
  } finally {
    project.close();
  }
}

it("reuses a converted copy after the project is reopened", async () => {
  await source("a.avi", "one");
  const convert = converter();
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(convert).toHaveBeenCalledOnce();
  expect(await cached()).toHaveLength(1);
  expect(await scratch()).toEqual([]);
});

it("shares one conversion between concurrent range requests", async () => {
  await source("a.avi", "one");
  const convert = converter();
  const project = open(convert);
  const ranges = ["bytes=0-", "bytes=0-8", "bytes=10-12", "bytes=-3"];
  expect(await Promise.all(ranges.map((range) => project.play("a.avi", range)))).toEqual([
    "converted one",
    "converted",
    "one",
    "one",
  ]);
  project.close();
  expect(convert).toHaveBeenCalledOnce();
});

it("converts again when a source is replaced with the same length and modified time", async () => {
  await source("a.avi", "one");
  const { atime, mtime } = await fs.stat(at("media/a.avi"));
  const convert = converter();
  const project = open(convert);
  expect(await project.play("a.avi")).toBe("converted one");
  await source("a.avi", "two");
  await fs.utimes(at("media/a.avi"), atime, mtime);
  expect(await project.play("a.avi")).toBe("converted two");
  project.close();
  expect(await cached()).toHaveLength(1);
});

it("checks source bytes across sessions when file dates have limited precision", async () => {
  const stat = fs.stat;
  vi.spyOn(fs, "stat").mockImplementation(async (file, options) => {
    const info = await stat(file, options);
    if (file === at("media/a.avi")) {
      Object.assign(info, { ctimeNs: 100n, mtimeNs: 200n, ino: 0n });
    }
    return info;
  });
  await source("a.avi", "one");
  const convert = converter();
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(convert).toHaveBeenCalledOnce();
  await source("a.avi", "two");
  expect(await playOnce(convert, "a.avi")).toBe("converted two");
  expect(convert).toHaveBeenCalledTimes(2);
});

it("does not keep a copy of a source that changed during its conversion", async () => {
  await source("a.avi", "one");
  const convert = converter();
  const finish = convert.getMockImplementation();
  convert.mockImplementationOnce(async (relative) => {
    const name = await finish(relative);
    await source("a.avi", "two");
    return name;
  });
  expect(await playOnce(convert, "a.avi")).toBe("converted two");
  expect(convert).toHaveBeenCalledTimes(2);
  expect(await cached()).toHaveLength(1);
});

it("rechecks the source even when the cache cannot accept a new copy", async () => {
  await source("a.avi", "one");
  await fs.writeFile(at(".clawcut/proxies"), "unavailable");
  const convert = converter();
  const finish = convert.getMockImplementation();
  convert.mockImplementationOnce(async (relative) => {
    const name = await finish(relative);
    await source("a.avi", "replacement");
    return name;
  });
  expect(await playOnce(convert, "a.avi")).toBe("converted replacement");
  expect(convert).toHaveBeenCalledTimes(2);
  await vi.waitFor(async () => expect(await scratch()).toEqual([]));
});

it("does not serve or keep a partial copy when closing interrupts the conversion", async () => {
  await source("a.avi", "one");
  const convert = converter();
  convert.mockImplementationOnce(async (_, signal) => {
    await fs.mkdir(at(".clawcut/tmp/scratch"));
    await fs.writeFile(at(".clawcut/tmp/scratch/partial.mp4"), "conv");
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(Error("Media worker stopped")));
    });
  });
  const project = open(convert);
  const playing = project.play("a.avi");
  await vi.waitFor(async () => expect(await scratch()).toEqual(["scratch"]));
  project.close();
  expect(await playing).toBe(404);
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(await cached()).toHaveLength(1);
});

it("keeps a good copy when the project closes during verification", async () => {
  await source("a.avi", "one");
  const convert = converter();
  await playOnce(convert, "a.avi");
  const project = open(convert);
  const lstat = fs.lstat;
  vi.spyOn(fs, "lstat").mockImplementationOnce(async (file) => {
    project.close();
    return lstat(file);
  });
  expect(await project.play("a.avi")).toBe(404);
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(convert).toHaveBeenCalledOnce();
});

it("tries again after a failed conversion such as a full disk", async () => {
  await source("a.avi", "one");
  const convert = converter();
  convert.mockRejectedValueOnce(Error("No space left on device"));
  const project = open(convert);
  expect(await project.play("a.avi")).toBe(404);
  expect(await project.play("a.avi")).toBe("converted one");
  project.close();
});

it.each([
  ["truncated", (file) => fs.truncate(file, 4)],
  ["changed", (file) => fs.writeFile(file, "converted 0ne")],
  ["empty", (file) => fs.truncate(file, 0)],
])("replaces a %s copy", async (_, damage) => {
  await source("a.avi", "one");
  const convert = converter();
  await playOnce(convert, "a.avi");
  const [name] = await cached();
  await damage(at(".clawcut/proxies", name));
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(convert).toHaveBeenCalledTimes(2);
});

it.skipIf(process.platform === "win32")("never follows a link in the cache", async () => {
  await source("a.avi", "one");
  const convert = converter();
  await playOnce(convert, "a.avi");
  const [name] = await cached();
  const outside = at("outside.mp4");
  await fs.rename(at(".clawcut/proxies", name), outside);
  await fs.symlink(outside, at(".clawcut/proxies", name));
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(convert).toHaveBeenCalledTimes(2);
  expect((await fs.lstat(at(".clawcut/proxies", name))).isFile()).toBe(true);
  expect(await fs.readFile(outside, "utf8")).toBe("converted one");

  // A linked cache folder falls back to a copy for this session only.
  await fs.rm(at(".clawcut/proxies"), { recursive: true });
  await fs.mkdir(at("elsewhere"));
  await fs.symlink(at("elsewhere"), at(".clawcut/proxies"));
  expect(await playOnce(convert, "a.avi")).toBe("converted one");
  expect(await fs.readdir(at("elsewhere"))).toEqual([]);
  await vi.waitFor(async () => expect(await scratch()).toEqual([]));
});

it("recovers when the cache folder is deleted while the project is open", async () => {
  await source("a.avi", "one");
  const convert = converter();
  const project = open(convert);
  await project.play("a.avi");
  await fs.rm(at(".clawcut/proxies"), { recursive: true });
  expect(await project.play("a.avi")).toBe("converted one");
  project.close();
  expect(convert).toHaveBeenCalledTimes(2);
});

it("evicts the least recently used copy but none played in this session", async () => {
  await Promise.all(["a.avi", "b.avi", "c.avi"].map((name) => source(name, "one")));
  const convert = converter();
  // Each copy is 13 bytes. The limit holds two.
  await playOnce(convert, "a.avi", 26);
  await playOnce(convert, "b.avi", 26);
  await age("a.avi", 1000);
  await age("b.avi", 2000);
  // Playing a copy again makes it the most recent.
  await playOnce(convert, "a.avi", 26);
  await playOnce(convert, "c.avi", 26);
  expect(await names()).toEqual(["a.avi", "c.avi"]);

  const project = open(convert, 13);
  expect(await project.play("a.avi")).toBe("converted one");
  expect(await names()).toEqual(["a.avi"]);
  expect(await project.play("b.avi")).toBe("converted one");
  expect(await names()).toEqual(["a.avi", "b.avi"]);
  convert.mockClear();
  expect(await project.play("a.avi", "bytes=10-")).toBe("one");
  expect(convert).not.toHaveBeenCalled();
  project.close();
});

it("removes copies of deleted sources and leaves other files alone", async () => {
  await source("a.avi", "one");
  await source("b.avi", "one");
  const convert = converter();
  await playOnce(convert, "a.avi");
  await fs.writeFile(at(".clawcut/proxies/notes.txt"), "keep");
  await fs.unlink(at("media/a.avi"));
  await playOnce(convert, "b.avi");
  expect(await cached()).toEqual([expect.stringMatching(/^b\.avi\./), "notes.txt"]);
});

it("keeps playing when Windows refuses to delete or replace a locked copy", async () => {
  await Promise.all(["a.avi", "b.avi"].map((name) => source(name, "one")));
  const convert = converter();
  await playOnce(convert, "a.avi", 13);
  const locked = Object.assign(Error("locked"), { code: "EBUSY" });
  const unlink = vi.spyOn(fs, "unlink").mockRejectedValue(locked);
  expect(await playOnce(convert, "b.avi", 13)).toBe("converted one");
  expect(await cached()).toHaveLength(2);
  unlink.mockRestore();
  // The next use finishes the eviction.
  expect(await playOnce(convert, "b.avi", 13)).toBe("converted one");
  expect(await cached()).toEqual([expect.stringMatching(/^b\.avi\./)]);

  vi.spyOn(fs, "rename").mockRejectedValue(locked);
  await fs.rm(at(".clawcut/proxies"), { recursive: true });
  expect(await playOnce(convert, "b.avi")).toBe("converted one");
  expect(await cached()).toEqual([]);
  await vi.waitFor(async () => expect(await scratch()).toEqual([]));
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "plays an existing copy from a read-only project",
  async () => {
    await source("a.avi", "one");
    const convert = converter();
    await playOnce(convert, "a.avi");
    const folders = ["media", ".clawcut/tmp", ".clawcut/proxies", ".clawcut", ""];
    const [name] = await cached();
    await fs.chmod(at(".clawcut/proxies", name), 0o444);
    await Promise.all(folders.map((folder) => fs.chmod(at(folder), 0o555)));
    try {
      expect(await playOnce(convert, "a.avi")).toBe("converted one");
      expect(convert).toHaveBeenCalledOnce();
    } finally {
      for (const folder of folders.toReversed()) {
        await fs.chmod(at(folder), 0o755);
      }
    }
  },
);
