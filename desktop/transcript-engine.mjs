import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, statfs } from "node:fs/promises";
import { z } from "zod";
import { canSuspend, suspension } from "./worker-group.mjs";

export const chunkFrames = 30 * 120;
const word = z
  .strictObject({
    start: z.int().nonnegative(),
    end: z.int().positive(),
    text: z.string().max(2000),
  })
  .refine((w) => w.end > w.start);
export const timedWords = z.array(word).max(10_000);

// The scheduler only knows about source frames and timed words. This adapter
// uses the same installed CLI and cached checkpoint as finished-mix exports.
export function whisperEngine(session, worker) {
  const group = canSuspend ? suspension() : undefined;
  return {
    version: "whisper-base-a0-v1",
    // Without this the scheduler cancels the window and starts it over later.
    suspension: group,
    async transcribe(asset, at, signal) {
      const result = await worker(
        session,
        {
          op: "transcribe",
          path: asset.path,
          at,
          frames: Math.min(chunkFrames, asset.frames - at),
        },
        signal,
        group,
      );
      if (result?.unavailable === true) {
        return null;
      }
      return timedWords.parse(result);
    },
  };
}

export async function fingerprint(file) {
  const s = await stat(file, { bigint: true });
  if (!s.isFile()) {
    throw Error("Unavailable source");
  }
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}

// Reuse a hash only if any later write must change the fingerprint. exFAT, FAT,
// HFS+ and SMB round the change time, and network drives can report an old one.
// So require a precise time, on the same kind of file system as the database.
// A file changed moments ago could also change again within the same tick.
async function lasting(file, stamp, home) {
  const changed = BigInt(stamp.slice(stamp.lastIndexOf(":") + 1));
  const age = BigInt(Date.now()) - changed / 1_000_000n;
  if (changed % 100n === 0n || age < 2000n) {
    return false;
  }
  const [source, database] = await Promise.all([statfs(file), statfs(home)]);
  return source.type === database.type;
}

async function contentHash(file, stamp, store, signal) {
  const reusable = await lasting(file, stamp, store.home).catch(() => false);
  if (reusable) {
    const saved = await store.recall(stamp).catch(() => {});
    if (/^[0-9a-f]{64}$/.test(saved)) {
      return saved;
    }
  }
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file, { signal })) {
    hash.update(bytes);
  }
  const digest = hash.digest("hex");
  // Never save a hash for a file that changed while it was being read.
  if (reusable && stamp === (await fingerprint(file))) {
    // Nothing waits for this. If it fails, the next open reads the file again.
    void store.remember(stamp, digest).catch(() => {});
  }
  return digest;
}

// The saved hash covers only the bytes. Engine and asset details join it here.
export async function contentKey(file, stamp, asset, { store, engine, signal }) {
  const digest = await contentHash(file, stamp, store, signal);
  return [engine.version, chunkFrames, asset.frames, digest].join(":");
}
