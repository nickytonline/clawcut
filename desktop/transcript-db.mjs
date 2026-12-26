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

// Content hashes by file fingerprint: numbers and times, never a name or path.
// They only save rereading a recording, so give up quickly on a locked database.
// Older databases gain the table on the first write. Replacing a row renews its
// rowid, so trimming drops the entries written longest ago.
const maxRecordings = 10_000;
let find, save, trim;
function optional(run) {
  db.exec("PRAGMA busy_timeout=100");
  try {
    return run();
  } finally {
    db.exec("PRAGMA busy_timeout=3000");
  }
}
function recall(stamp) {
  find ??= db.prepare("SELECT sha256 FROM recordings WHERE fingerprint=?");
  return find.get(stamp)?.sha256;
}
function remember(stamp, digest) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS recordings (fingerprint TEXT PRIMARY KEY, sha256 TEXT NOT NULL)",
  );
  save ??= db.prepare("INSERT OR REPLACE INTO recordings VALUES(?,?)");
  trim ??= db.prepare(
    "DELETE FROM recordings WHERE rowid <= (SELECT max(rowid) FROM recordings) - ?",
  );
  save.run(stamp, digest);
  trim.run(maxRecordings);
}
parentPort.on("message", ({ id, key, at, words, stamp, digest }) => {
  try {
    if (digest !== undefined) {
      optional(() => remember(stamp, digest));
      parentPort.postMessage({ id });
    } else if (stamp !== undefined) {
      parentPort.postMessage({ id, rows: optional(() => recall(stamp)) });
    } else if (words !== undefined) {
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
