import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { contentKey, fingerprint } from "./transcript-engine.mjs";
import { transcriptStore } from "./transcript-store.mjs";
import { studioTranscriptStore } from "./studio-transcripts.mjs";
import { startTranscription } from "./transcription.mjs";

vi.mock("node:fs", async (original) => {
  const actual = await original();
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) };
});

// NTFS reports change times in 100 ns steps like SMB does, so Windows always hashes.
const reuses = it.skipIf(process.platform === "win32");
const asset = { id: "a", frames: 120, audio: true, path: "media/a.wav", kind: "audio" };
const words = [{ start: 100, end: 800, text: " First" }];
const engine = { version: "test", transcribe: async () => null };
const wrong = "0".repeat(64);
let home, file, stores, clock;

// A precise clock can land on a 100 ns boundary by chance. A coarse
// clock (including NTFS) always does, so keep the real fallback there.
async function precise(target) {
  if (process.platform === "win32") {
    return;
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    const { ctimeNs, atime, mtime } = await fs.stat(target, { bigint: true });
    if (ctimeNs % 100n !== 0n) {
      return;
    }
    await fs.utimes(target, atime, mtime);
  }
}
function open(factory = transcriptStore) {
  const store = factory(home);
  stores.push(store);
  return store;
}
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(tmpdir(), "hashes-"));
  file = path.join(home, "audio");
  stores = [];
  await fs.writeFile(file, "synthetic");
  await precise(file);
  // Only files that have been left alone for a while are remembered.
  const now = Date.now;
  clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 10_000);
  createReadStream.mockClear();
});
afterEach(async () => {
  clock?.mockRestore();
  await Promise.all(stores.map((store) => store.close()));
  await fs.rm(home, { recursive: true, force: true });
});
async function key(store, { source = file, frames = 120, version = "test", signal } = {}) {
  const stamp = await fingerprint(source);
  return contentKey(source, stamp, { frames }, { store, engine: { version }, signal });
}
function rows() {
  const db = new DatabaseSync(path.join(home, "clawcut.sqlite"));
  try {
    return db.prepare("SELECT * FROM recordings ORDER BY rowid").all();
  } finally {
    db.close();
  }
}
// Hashes once and waits for the background write.
async function remembered(store = open()) {
  const saved = vi.spyOn(store, "remember");
  const result = await key(store);
  expect(saved).toHaveBeenCalledOnce();
  await saved.mock.results[0].value;
  createReadStream.mockClear();
  return result;
}
// Opens a project in a new scheduler, as after a restart.
async function restore(store = open()) {
  const done = Promise.withResolvers();
  const speech = startTranscription({ store, engine, resolve: async () => file }, (s) => {
    if (["complete", "unavailable", "failed"].includes(s.status)) {
      done.resolve(s.status);
    }
  });
  const clips = [
    {
      id: "title",
      track: "video",
      start: 0,
      offset: 0,
      layout: "fit",
      muted: false,
      fade: false,
      card: "Demo",
      frames: 120,
    },
    {
      id: "v",
      layout: "fit",
      muted: false,
      fade: false,
      track: "voice",
      asset: "a",
      start: 0,
      offset: 0,
      frames: 120,
    },
  ];
  speech.send({ type: "SYNC", project: { assets: [asset], clips }, busy: false, revision: "a" });
  const status = await done.promise;
  const { phrases } = speech.read({}, "editor", "a");
  speech.stop();
  return { status, text: phrases.map((phrase) => phrase.text.trim()) };
}

reuses("restores saved words after a restart without reading the recording again", async () => {
  const store = open();
  await store.put(await remembered(store), 0, words);
  expect(await restore()).toEqual({ status: "complete", text: ["First"] });
  expect(createReadStream).not.toHaveBeenCalled();
});

reuses("reuses a recording across Blood and Electron without rereading it", async () => {
  const native = open(studioTranscriptStore);
  await native.put(await remembered(native), 0, words);
  await native.close();
  expect(await restore()).toEqual({ status: "complete", text: ["First"] });
  expect(await restore(open(studioTranscriptStore))).toEqual({
    status: "complete",
    text: ["First"],
  });
  expect(createReadStream).not.toHaveBeenCalled();
});

it.each([
  [
    "edited in place with its modified time restored",
    (stat) => fs.writeFile(file, "different").then(() => fs.utimes(file, stat.atime, stat.mtime)),
  ],
  [
    "replaced by a file with the same size and modified time",
    async (stat) => {
      await fs.writeFile(file + "2", "different");
      await fs.utimes(file + "2", stat.atime, stat.mtime);
      await fs.rename(file + "2", file);
    },
  ],
  [
    "deleted and written again",
    async () => {
      await fs.unlink(file);
      await fs.writeFile(file, "different");
    },
  ],
])("never shows saved words for a recording %s", async (_, change) => {
  const store = open();
  const before = await key(store);
  await store.put(before, 0, words);
  await change(await fs.stat(file));
  await precise(file);
  createReadStream.mockClear();
  // Whisper is unavailable here, so no words can come from anywhere else.
  expect(await restore(store)).toEqual({ status: "unavailable", text: [] });
  expect(createReadStream).toHaveBeenCalledOnce();
});

reuses("reads copies again but finds the same words", async () => {
  const store = open();
  const original = await remembered(store);
  const source = file + "-copy";
  await fs.copyFile(file, source);
  const { atime, mtime } = await fs.stat(file);
  await fs.utimes(source, atime, mtime);
  expect(await key(store, { source })).toBe(original);
  expect(createReadStream).toHaveBeenCalledOnce();
});

reuses("keeps the asset length and engine version out of the saved hash", async () => {
  const store = open();
  const original = await remembered(store);
  const keys = [original, await key(store, { frames: 90 }), await key(store, { version: "next" })];
  expect(createReadStream).not.toHaveBeenCalled();
  expect(new Set(keys).size).toBe(3);
  expect(rows()).toHaveLength(1);
});

it("never saves a hash for a recording that changes or is cancelled while being read", async () => {
  const store = {
    home,
    recall: async () => fs.appendFile(file, " and more"),
    remember: vi.fn(async () => {}),
  };
  await key(store);
  expect(createReadStream).toHaveBeenCalledOnce();
  await precise(file);
  store.recall = async () => undefined;
  await expect(key(store, { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(store.remember).not.toHaveBeenCalled();
});

it.each([
  ["a rounded change time", (stamp) => stamp.replace(/\d\d$/, "00")],
  ["a change moments ago", (stamp) => stamp, () => clock.mockRestore()],
  ["a change time ahead of the clock", (stamp) => stamp, () => clock.mockReturnValue(0)],
  ["another kind of file system", (stamp) => stamp, () => {}, "/dev"],
  ["an unreadable file system", (stamp) => stamp, () => {}, "/missing"],
])("reads the recording when its fingerprint has %s", async (_, alter, prepare, where = home) => {
  const store = { home: where, recall: vi.fn(async () => wrong), remember: vi.fn(async () => {}) };
  await precise(file);
  prepare?.();
  const context = { store, engine };
  expect(await contentKey(file, alter(await fingerprint(file)), asset, context)).not.toContain(
    wrong,
  );
  expect(createReadStream).toHaveBeenCalledOnce();
  expect(store.recall).not.toHaveBeenCalled();
  expect(store.remember).not.toHaveBeenCalled();
});

it("reads the recording when the saved hash is unavailable or malformed", async () => {
  const expected = await key({
    home,
    recall: async () => undefined,
    remember: async () => {},
  });
  const unavailable = vi.fn().mockRejectedValue(Error("Transcript storage unavailable."));
  for (const recall of [async () => "damaged", async () => null, unavailable]) {
    expect(await key({ home, recall, remember: unavailable })).toBe(expected);
  }
});

reuses("adds saved hashes to an existing database and shares them between instances", async () => {
  const old = new DatabaseSync(path.join(home, "clawcut.sqlite"));
  old.exec(
    "CREATE TABLE speech (source TEXT NOT NULL, first_frame INTEGER NOT NULL, words TEXT NOT NULL, PRIMARY KEY(source, first_frame)) WITHOUT ROWID",
  );
  old.close();
  const [first, second] = [open(), open()];
  expect(await second.recall("none").catch(() => "missing table")).toBe("missing table");
  const original = await remembered(first);
  await first.put(original, 0, words);
  expect(await key(second)).toBe(original);
  expect(createReadStream).not.toHaveBeenCalled();
  expect((await restore(second)).text).toEqual(["First"]);
});

reuses("still restores words when the table of saved hashes is damaged", async () => {
  const store = open();
  await store.put(await remembered(store), 0, words);
  await store.close();
  const name = path.join(home, "clawcut.sqlite");
  const db = new DatabaseSync(name);
  const { page } = db
    .prepare("SELECT rootpage AS page FROM sqlite_master WHERE name='recordings'")
    .get();
  const { page_size: size } = db.prepare("PRAGMA page_size").get();
  db.close();
  const handle = await fs.open(name, "r+");
  await handle.write(Buffer.alloc(size, 0xff), 0, size, (page - 1) * size);
  await handle.close();
  const reopened = open();
  await expect(reopened.recall(await fingerprint(file))).rejects.toThrow();
  expect(await restore(reopened)).toEqual({ status: "complete", text: ["First"] });
  expect(createReadStream).toHaveBeenCalledOnce();
});

reuses("still restores words when another program locks the database", async () => {
  const store = open();
  await store.put(await remembered(store), 0, words);
  const other = new DatabaseSync(path.join(home, "clawcut.sqlite"));
  other.exec("BEGIN EXCLUSIVE");
  const recall = store.recall;
  store.recall = async (stamp) => {
    try {
      return await recall(stamp);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
  };
  expect(await restore(store)).toEqual({ status: "complete", text: ["First"] });
  expect(createReadStream).toHaveBeenCalledOnce();
});

// The real 10,000-row SQLite fixture can exceed five seconds on Windows CI.
it(
  "drops the oldest saved hashes instead of growing without limit",
  async () => {
    const store = open();
    await store.remember("first", wrong);
    const db = new DatabaseSync(path.join(home, "clawcut.sqlite"));
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO recordings SELECT 'row' || i, '${wrong}' FROM n`);
    db.close();
    // Saving an entry again makes it the newest.
    await store.remember("row1", wrong);
    await store.remember("last", wrong);
    const saved = rows().map((row) => row.fingerprint);
    expect(saved.length).toBeLessThanOrEqual(10_000);
    expect(saved.slice(-2)).toEqual(["row1", "last"]);
    expect(saved).not.toContain("first");
    expect(saved).toContain("row10000");
  },
  process.platform === "win32" ? 15_000 : undefined,
);
