import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { transcriptStore } from "./transcript-store.mjs";
import { studioTranscriptStore } from "./studio-transcripts.mjs";

const hash = "a".repeat(64);
const source = `whisper-base-a0-v1:3600:7200:${hash}`;
const stamp = "16777232:1234567:4096:1700000000000000000:1700000000000000123";
const words = [{ start: 170, end: 440, text: " Démo 🌲\n'quoted' \u0000" }];
const unavailable = "Transcript storage unavailable.";
// Allow extra time on Windows CI for the multi-worker cache migration and
// the 10,000-row fixture. Keep the contention tests on their usual deadlines.
const cacheFixtureTimeout = process.platform === "win32" ? 15_000 : undefined;
let home, file, stores;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(tmpdir(), "Démo cache-"));
  file = path.join(home, "clawcut.sqlite");
  stores = [];
});
function open(factory = studioTranscriptStore) {
  const store = factory(home);
  stores.push(store);
  return store;
}
afterEach(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await fs.rm(home, { recursive: true, force: true });
});

it(
  "opens a copy of an older Electron cache and shares new words and hashes both ways",
  async () => {
    const original = open(transcriptStore);
    await original.put(source, 3600, []);
    await original.close();
    await fs.rename(file, file + ".old");
    await fs.copyFile(file + ".old", file);
    await fs.chmod(file, 0o644);
    const native = open();
    await expect(native.recall(stamp)).rejects.toThrow(unavailable);
    expect(await native.load(source)).toEqual([[3600, []]]);
    if (process.platform !== "win32") {
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    }
    await Promise.all([native.remember(stamp, hash), native.put(source, 0, words)]);
    const electron = open(transcriptStore);
    expect(await electron.load(source)).toEqual([
      [0, words],
      [3600, []],
    ]);
    expect(await electron.recall(stamp)).toBe(hash);
    await electron.put(source, 0, []);
    await electron.remember(stamp, "b".repeat(64));
    expect(await native.recall(stamp)).toBe("b".repeat(64));
    expect(await native.load(source)).toEqual([
      [0, []],
      [3600, []],
    ]);
    await native.close();
    expect(await open().load(source)).toEqual([
      [0, []],
      [3600, []],
    ]);
  },
  cacheFixtureTimeout,
);

it("creates a private SQLite file and lets two windows commit without losing either write", async () => {
  const first = open();
  const second = open();
  await Promise.all([first.put(source, 3600, []), second.put(source, 0, words)]);
  if (process.platform !== "win32") {
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  }
  const electron = open(transcriptStore);
  expect(await electron.load(source)).toEqual([
    [0, words],
    [3600, []],
  ]);
  await first.put(source, 0, []);
  expect(await second.load(source)).toEqual([
    [0, []],
    [3600, []],
  ]);
  expect(await second.load(source.replace(hash, "c".repeat(64)))).toEqual([]);
});

it(
  "renews hashes on replacement and trims old rows at the 10,000-entry limit",
  async () => {
    const native = open();
    await native.remember(stamp, hash);
    const db = new DatabaseSync(file);
    try {
      db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
      INSERT INTO recordings SELECT '1:2:3:4:' || i, '${hash}' FROM n`);
      await native.remember("1:2:3:4:1", "b".repeat(64));
      await native.remember("1:2:3:4:10001", hash);
      expect(await native.recall(stamp)).toBeUndefined();
      expect(await native.recall("1:2:3:4:1")).toBe("b".repeat(64));
      expect(await native.recall("1:2:3:4:10000")).toBe(hash);
      expect(db.prepare("SELECT count(*) AS n FROM recordings").get().n).toBeLessThanOrEqual(
        10_000,
      );
      expect(db.prepare("PRAGMA integrity_check").get().integrity_check).toBe("ok");
    } finally {
      db.close();
    }
  },
  cacheFixtureTimeout,
);

it("gives up quickly on a locked hash, then reads words after the lock is released", async () => {
  const native = open();
  await native.remember(stamp, hash);
  await native.put(source, 0, words);
  const other = new DatabaseSync(file);
  try {
    other.exec("BEGIN EXCLUSIVE");
    const start = performance.now();
    await expect(native.recall(stamp)).rejects.toThrow(unavailable);
    expect(performance.now() - start).toBeLessThan(2000);
    const loaded = native.load(source);
    await delay(150);
    other.exec("ROLLBACK");
    expect(await loaded).toEqual([[0, words]]);
  } finally {
    other.close();
  }
});

it("closes during contention, rejects queued work and ignores late replies", async () => {
  const native = open();
  await native.put(source, 0, words);
  const other = new DatabaseSync(file);
  try {
    other.exec("BEGIN EXCLUSIVE");
    const pending = Promise.allSettled([native.load(source), native.put(source, 0, [])]);
    const closed = native.close();
    expect((await pending).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    await expect(native.load(source)).rejects.toThrow(unavailable);
    other.exec("ROLLBACK");
    await closed;
  } finally {
    other.close();
  }
  expect(await open().load(source)).toEqual([[0, words]]);
});

it("preserves a damaged database and recovers when it is replaced", async () => {
  const native = open();
  await fs.writeFile(file, "damaged cache");
  await expect(native.put(source, 0, words)).rejects.toThrow(unavailable);
  expect(await fs.readFile(file, "utf8")).toBe("damaged cache");
  await fs.unlink(file);
  expect(await native.load(source)).toEqual([]);
  await native.put(source, 0, words);
  const db = new DatabaseSync(file);
  try {
    db.exec("UPDATE speech SET words='not json'");
    await expect(native.load(source)).rejects.toThrow(unavailable);
    await native.put(source, 0, words);
    expect(await native.load(source)).toEqual([[0, words]]);
  } finally {
    db.close();
  }
});

it("can still read speech when the recordings table is corrupt", async () => {
  const native = open();
  await native.put(source, 0, words);
  await native.remember(stamp, hash);
  const db = new DatabaseSync(file);
  const { page } = db
    .prepare("SELECT rootpage AS page FROM sqlite_master WHERE name='recordings'")
    .get();
  const { page_size: size } = db.prepare("PRAGMA page_size").get();
  db.close();
  const handle = await fs.open(file, "r+");
  await handle.write(Buffer.alloc(size, 0xff), 0, size, (page - 1) * size);
  await handle.close();
  await expect(native.recall(stamp)).rejects.toThrow(unavailable);
  expect(await native.load(source)).toEqual([[0, words]]);
});

it("rejects paths, invalid cache entries and links to another file", async () => {
  const native = open();
  await expect(native.put("media/private.wav", 0, words)).rejects.toThrow();
  await expect(native.remember("media/private.wav", hash)).rejects.toThrow();
  await expect(native.remember(stamp, "invalid")).rejects.toThrow();
  await expect(native.put(source, -1, words)).rejects.toThrow();
  await expect(native.put(source, 0, [{ start: 5, end: 1, text: "bad" }])).rejects.toThrow();
  expect(await fs.readdir(home)).toEqual([]);
  const target = path.join(home, "other");
  await fs.writeFile(target, "");
  await fs.link(target, file);
  await expect(native.put(source, 0, words)).rejects.toThrow(unavailable);
  if (process.platform !== "win32") {
    await fs.unlink(file);
    await fs.symlink(target, file);
    await expect(native.put(source, 0, words)).rejects.toThrow(unavailable);
  }
  expect((await fs.stat(target)).size).toBe(0);
});
