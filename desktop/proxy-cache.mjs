import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

// Raise this when playback_proxy in backend/media.py changes its output.
const recipe = 1;
// At 40 MB a minute, this holds around two hours of video.
const maximum = 5_000_000_000;
const folder = ".clawcut/proxies";
const entryName = /^(([\w-]{1,64}\.[a-z0-9]{1,8})\.[a-f0-9]{16})\.([a-f0-9]{32})\.mp4$/;

export async function proxySource(file) {
  const { dev, ino, size, mtimeNs, ctimeNs } = await fs.stat(file, { bigint: true });
  const identity = createHash("sha256").update([recipe, dev, ino, size, mtimeNs, ctimeNs].join());
  const key = path.basename(file) + "." + identity.digest("hex").slice(0, 16);
  // A same-size edit can preserve both dates on Windows and coarse clocks.
  // Include source bytes in the checksum there, once per open, never per seek.
  return {
    key,
    async checksum(signal) {
      return ctimeNs % 100n === 0n ? digest(file, "", signal) : "";
    },
  };
}

async function digest(file, prefix, signal) {
  const hash = createHash("sha256").update(prefix);
  await pipeline(createReadStream(file), hash, { signal });
  return hash.digest("hex").slice(0, 32);
}

// Converted copies survive closing the project. Each name holds the source
// identity and a checksum of the copy, so one rename publishes everything.
export function proxyCache(root, inside, limit = maximum) {
  // Never evict a copy that this session may still be playing.
  const used = new Set();

  async function directory() {
    await inside(root, ".clawcut");
    await fs.mkdir(path.join(root, folder)).catch(() => {});
    return inside(root, folder);
  }

  async function current(filename) {
    try {
      return (await proxySource(await inside(root, "media/" + filename))).key;
    } catch (error) {
      if (error.code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
  }

  async function sweep(dir) {
    const kept = [];
    let total = 0;
    for (const name of await fs.readdir(dir)) {
      const [, key, filename] = entryName.exec(name) ?? [];
      if (!key) {
        continue;
      }
      const file = path.join(dir, name);
      if ((await current(filename)) !== key) {
        // Windows can refuse while a player holds the file. Try again next time.
        await fs.unlink(file).catch(() => {});
        continue;
      }
      const { size, mtimeMs } = await fs.lstat(file);
      total += size;
      kept.push({ file, name, size, mtimeMs });
    }
    for (const { file, name, size } of kept.toSorted((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (total <= limit) {
        break;
      }
      if (!used.has(name)) {
        try {
          await fs.unlink(file);
          total -= size;
        } catch {
          // A locked copy still counts. Try the next oldest copy.
          continue;
        }
      }
    }
  }

  return {
    async find(key, checksum, signal) {
      const dir = await directory();
      for (const name of await fs.readdir(dir)) {
        const match = entryName.exec(name);
        if (match?.[1] !== key) {
          continue;
        }
        const file = path.join(dir, name);
        used.add(name);
        try {
          await inside(root, folder + "/" + name);
          if (
            (await fs.lstat(file)).isFile() &&
            (await digest(file, checksum, signal)) === match[3]
          ) {
            // The modified time records the last use for eviction.
            const now = new Date();
            await fs.utimes(file, now, now).catch(() => {});
            await sweep(dir).catch(() => {});
            return folder + "/" + name;
          }
        } catch {
          // An interrupted read does not mean the copy was damaged.
          signal.throwIfAborted();
        }
        used.delete(name);
        await fs.unlink(file).catch(() => {});
      }
    },
    async publish(key, checksum, file, signal) {
      const dir = await directory();
      const name = key + "." + (await digest(file, checksum, signal)) + ".mp4";
      used.add(name);
      await fs.rename(file, path.join(dir, name));
      await sweep(dir).catch(() => {});
      return folder + "/" + name;
    },
  };
}
