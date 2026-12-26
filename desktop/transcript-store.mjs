import { Worker } from "node:worker_threads";
import path from "node:path";
import { randomUUID } from "node:crypto";

export function transcriptStore(home) {
  const pending = new Map();
  const worker = new Worker(new URL("./transcript-db.mjs", import.meta.url), {
    workerData: path.join(home, "clawcut.sqlite"),
  });
  const error = new Error("Transcript storage unavailable.");
  worker.on("message", ({ id, rows, error: failed }) => {
    const request = pending.get(id);
    pending.delete(id);
    if (failed) {
      request?.reject(error);
    } else {
      request?.resolve(rows);
    }
  });
  function rejectPending() {
    for (const job of pending.values()) {
      job.reject(error);
    }
    pending.clear();
  }
  worker.on("error", rejectPending);
  worker.on("exit", rejectPending);
  function send(data) {
    return new Promise((resolve, reject) => {
      if (worker.threadId === -1) {
        reject(error);
        return;
      }
      const id = randomUUID();
      worker.postMessage({ id, ...data });
      pending.set(id, { resolve, reject });
    });
  }
  return {
    home,
    recall: (stamp) => send({ stamp }),
    remember: (stamp, digest) => send({ stamp, digest }),
    load: (key) => send({ key }),
    put: (key, at, words) => send({ key, at, words }),
    close: () => worker.terminate(),
  };
}
