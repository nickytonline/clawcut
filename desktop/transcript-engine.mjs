import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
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

export async function contentKey(file, asset, version, signal) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file, { signal })) {
    hash.update(bytes);
  }
  return [version, chunkFrames, asset.frames, hash.digest("hex")].join(":");
}
