import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import fs from "node:fs";

// Never wait for a lock. An unreadable store falls back to OpenClaw's own check.
function read(file, query) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) {
    throw Error("Unknown sign-in layout");
  }
  const db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
  try {
    return [stat.dev, stat.ino, query(db)];
  } finally {
    db.close();
  }
}

/**
 * Identify the sign-in saved by the pinned OpenClaw version. Any write to it
 * changes the result, while other database activity does not. SQLite returns
 * only names, types and times, so credentials never enter this process.
 * Throws when the layout is unfamiliar.
 */
export function savedSignIn(state) {
  const shared = read(path.join(state, "state", "openclaw.sqlite"), (db) => {
    // One statement reads one snapshot, even while OpenClaw is writing.
    const rows = db
      .prepare(
        `SELECT s.state_key AS key, s.updated_at_ms AS updated, p.key AS id,
           json_extract(p.value, '$.type') AS type,
           json_extract(p.value, '$.provider') AS provider,
           s.state_key = 'auth.sharedStore'
             AND json_extract(s.value_json, '$.location') = 'state-db' AS located
         FROM config_machine_state s
         LEFT JOIN json_each(s.value_json, '$.profiles') p
           ON s.state_key = 'authProfiles.store'
         WHERE s.state_key IN ('auth.sharedStore', 'authProfiles.store', 'authProfiles.state')
         ORDER BY s.state_key, p.key`,
      )
      .all();
    if (!rows.some((row) => row.located) || !rows.some((row) => row.id && row.type)) {
      throw Error("Unknown sign-in layout");
    }
    return rows;
  });
  // An agent can have its own sign-ins, which Clawcut never creates.
  const agent = path.join(state, "agents", "main", "agent", "openclaw-agent.sqlite");
  if (!fs.lstatSync(agent, { throwIfNoEntry: false })) {
    return JSON.stringify([shared, null]);
  }
  const own = read(agent, (db) => {
    const { count } = db
      .prepare(
        `SELECT (SELECT count(*) FROM auth_profile_store)
           + (SELECT count(*) FROM auth_profile_state) AS count`,
      )
      .get();
    if (count) {
      throw Error("Unknown sign-in layout");
    }
    return count;
  });
  return JSON.stringify([shared, own]);
}

/**
 * A provider entry in OpenClaw's config can send a plan request to the paid API
 * even with a valid ChatGPT sign-in. Clawcut never adds one, so refuse any, along
 * with included files and anything this cannot read as plain JSON.
 */
export function planOnly(config) {
  try {
    const text = fs.readFileSync(config, "utf8");
    const { models } = JSON.parse(text, (key, value) => {
      if (key === "$include") {
        throw Error("Unknown config layout");
      }
      return value;
    });
    return !Object.keys(models?.providers ?? {}).length;
  } catch {
    return false;
  }
}
