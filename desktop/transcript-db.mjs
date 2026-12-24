// Only this worker opens the host cache. No project IDs, filenames or paths in SQL.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { chmodSync } from "node:fs";

const db = new DatabaseSync(workerData);
chmodSync(workerData, 0o600);
db.exec(`
  PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS speech (
    source TEXT NOT NULL, first_frame INTEGER NOT NULL, words TEXT NOT NULL,
    PRIMARY KEY(source, first_frame)
  ) WITHOUT ROWID;
`);
const read = db.prepare(
  "SELECT first_frame, words FROM speech WHERE source=? ORDER BY first_frame",
);
const put = db.prepare("INSERT OR REPLACE INTO speech VALUES(?,?,?)");
parentPort.on("message", ({ id, key, at, words }) => {
  try {
    if (words !== undefined) {
      put.run(key, at, JSON.stringify(words));
      parentPort.postMessage({ id });
    } else {
      const rows = read.all(key).map((row) => [row.first_frame, JSON.parse(row.words)]);
      parentPort.postMessage({ id, rows });
    }
  } catch {
    parentPort.postMessage({ id, error: true });
  }
});
