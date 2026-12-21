import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import pino from "pino";

const ownedFile =
  /^(?:clawcut-\d{4}-\d{2}-\d{2}-\d{6}\.jsonl|openshell-clawcut-[a-f0-9]{11}-\d{4}-\d{2}-\d{2}-\d{6}\.log)$/;

function localDay(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

// The archive outlives project sessions. Only rotate files we own. Retention
// is opt-in and independent of either viewer's memory limit.
export function logFiles(
  directory,
  {
    now = () => new Date(),
    maxBytes = 5 * 1024 * 1024,
    retentionDays = process.env.CLAWCUT_LOG_RETENTION_DAYS,
  } = {},
) {
  let pending = Promise.resolve();
  let queuedBytes = 0;
  let failed = false;
  let checkedDay;
  const active = new Map();
  function warn() {
    if (!failed) {
      process.stderr.write(
        "Clawcut could not save some diagnostic events. Live logging continues.\n",
      );
      failed = true;
    }
  }

  async function rotate(date, prefix, extension, bytes) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const names = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((item) => item.isFile() && ownedFile.test(item.name))
      .map((item) => item.name)
      .sort();
    const day = localDay(date);
    if (checkedDay !== day && /^[1-9]\d{0,3}$/.test(retentionDays)) {
      const cutoff = date.getTime() - Number(retentionDays) * 86_400_000;
      for (const name of names) {
        if (!name.includes("-" + day + "-")) {
          const file = path.join(directory, name);
          if ((await fs.stat(file)).mtimeMs < cutoff) {
            await fs.unlink(file);
          }
        }
      }
    }
    checkedDay = day;
    const previous = names.findLast((name) => name.startsWith(prefix));
    let number = previous ? Number(previous.slice(prefix.length, -extension.length)) : 1;
    let size = previous ? (await fs.stat(path.join(directory, previous))).size : 0;
    if (size && size + bytes > maxBytes) {
      number++;
      size = 0;
    }
    const name = prefix + String(number).padStart(6, "0") + extension;
    return { prefix, file: path.join(directory, name), size };
  }

  function enqueue(line, sandbox) {
    const bytes = Buffer.byteLength(line);
    if (queuedBytes + bytes > 8 * 1024 * 1024) {
      warn();
      return;
    }
    const date = now();
    const source = sandbox ? "openshell-" + sandbox : "clawcut";
    const prefix = source + "-" + localDay(date) + "-";
    const type = sandbox ? ".log" : ".jsonl";
    queuedBytes += bytes;
    pending = pending.then(async () => {
      try {
        let current = active.get(type);
        if (current?.prefix !== prefix || current.size + bytes > maxBytes) {
          current = await rotate(date, prefix, type, bytes);
          active.set(type, current);
        }
        await fs.appendFile(current.file, line, {
          mode: 0o600,
          flag: constants.O_APPEND | constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW,
        });
        current.size += bytes;
      } catch {
        active.delete(type);
        warn();
      } finally {
        queuedBytes -= bytes;
      }
    });
  }

  return {
    logger: pino(
      { base: null, timestamp: false },
      pino.multistream([
        // The logger owns the threshold, including live changes in Settings.
        { level: "trace", stream: process.stderr },
        {
          level: "trace",
          stream: {
            write(line) {
              enqueue(line);
            },
          },
        },
      ]),
    ),
    sandboxLine(sandbox, line) {
      if (/^clawcut-[a-f0-9]{11}$/.test(sandbox)) {
        enqueue(line + "\n", sandbox);
      }
    },
    get failed() {
      return failed;
    },
    flush: () => pending,
  };
}
