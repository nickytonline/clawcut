import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planOnly, savedSignIn } from "./chatgpt-signin.mjs";

const oauth = { type: "oauth", provider: "openai", access: "secret-token" };
describe("saved ChatGPT sign-in", () => {
  let state;
  let db;
  let agent;
  const put = (key, value, updated = 1) =>
    db
      .prepare("INSERT OR REPLACE INTO config_machine_state VALUES (?, ?, ?)")
      .run(key, JSON.stringify(value), updated);
  const store = (profiles, updated) => put("authProfiles.store", { version: 1, profiles }, updated);
  beforeEach(() => {
    state = fs.mkdtempSync(path.join(os.tmpdir(), "clawcut-signin-"));
    fs.mkdirSync(path.join(state, "state"));
    fs.mkdirSync(path.join(state, "agents/main/agent"), { recursive: true });
    db = new DatabaseSync(path.join(state, "state/openclaw.sqlite"));
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE config_machine_state (state_key TEXT PRIMARY KEY, value_json TEXT, updated_at_ms INTEGER);
      CREATE TABLE activity (value TEXT)`);
    put("auth.sharedStore", { location: "state-db" });
    store({ "openai:clawcut": oauth });
    agent = new DatabaseSync(path.join(state, "agents/main/agent/openclaw-agent.sqlite"));
    agent.exec(`CREATE TABLE auth_profile_store (store_key TEXT, store_json TEXT, updated_at INTEGER);
      CREATE TABLE auth_profile_state (state_key TEXT, state_json TEXT, updated_at INTEGER)`);
  });
  afterEach(() => {
    for (const open of [db, agent]) {
      if (open.isOpen) {
        open.close();
      }
    }
    fs.rmSync(state, { recursive: true, force: true });
  });
  it("ignores other database activity and never returns credentials", () => {
    const before = savedSignIn(state);
    db.prepare("INSERT INTO activity VALUES (?)").run("reply");
    put("config.lastTouchedAt", "now", 9);
    expect(savedSignIn(state)).toBe(before);
    expect(before).toContain("openai:clawcut");
    expect(before).not.toContain("secret");
  });
  it("notices every change to the sign-in, including one still in the write-ahead log", () => {
    const seen = new Set([savedSignIn(state)]);
    const changes = [
      // Renewed, replaced by an API key without a new time, joined by one, reordered.
      () => store({ "openai:clawcut": oauth }, 2),
      () => store({ "openai:clawcut": { type: "api_key", provider: "openai", key: "sk" } }, 2),
      () => store({ "openai:clawcut": oauth, "openai:manual": { type: "api_key" } }, 2),
      () => put("authProfiles.state", { order: { openai: ["openai:manual"] } }, 2),
    ];
    for (const change of changes) {
      change();
      seen.add(savedSignIn(state));
    }
    expect(seen.size).toBe(changes.length + 1);
  });
  it("refuses a missing, moved, locked or unfamiliar store", () => {
    store({});
    expect(() => savedSignIn(state)).toThrow("Unknown sign-in layout");
    store({ "openai:clawcut": oauth });
    put("auth.sharedStore", { location: "agent-db" });
    expect(() => savedSignIn(state)).toThrow("Unknown sign-in layout");
    put("auth.sharedStore", { location: "state-db" });
    agent.prepare("INSERT INTO auth_profile_store VALUES ('primary', '{}', 1)").run();
    expect(() => savedSignIn(state)).toThrow("Unknown sign-in layout");
    agent.exec("DELETE FROM auth_profile_store; BEGIN EXCLUSIVE");
    expect(() => savedSignIn(state)).toThrow("locked");
    agent.exec("ROLLBACK; DROP TABLE auth_profile_state");
    expect(() => savedSignIn(state)).toThrow("auth_profile_state");
    agent.close();
    fs.rmSync(path.join(state, "agents"), { recursive: true });
    expect(savedSignIn(state)).toContain("openai:clawcut");
    db.exec("DROP TABLE config_machine_state");
    expect(() => savedSignIn(state)).toThrow("config_machine_state");
    db.close();
    fs.rmSync(path.join(state, "state"), { recursive: true });
    expect(() => savedSignIn(state)).toThrow("ENOENT");
  });
});

it("accepts only a config without its own providers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "clawcut-config-"));
  const file = path.join(root, "openclaw.json");
  const check = (text) => {
    fs.writeFileSync(file, text);
    return planOnly(file);
  };
  try {
    expect(planOnly(file)).toBe(false);
    expect(check('{"auth":{"order":{"openai":["openai:clawcut"]}},"models":{}}')).toBe(true);
    expect(check('{"models":{"providers":{}}}')).toBe(true);
    expect(check('{"models":{"providers":{"openai":{"auth":"api-key"}}}}')).toBe(false);
    expect(check('{"models":{"providers":{"OpenAI":{"apiKey":"sk"}}}}')).toBe(false);
    expect(check('{"models":{"$include":"./other.json"}}')).toBe(false);
    expect(check("{models: {}}")).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
