// Runs only during migration. Launch the native process with a private
// working directory and no executables on PATH. Only the test reads the
// compatibility reference. The server cannot start Electron or a relay.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { catalog } from "../desktop/editor-mcp.mjs";

const app = process.env.CLAWCUT_BLOOD_APP;
const executable = path.resolve(
  app ? path.join(app, "Contents/Resources/app/out") : "out",
  process.platform === "win32" ? "clawcut-native.exe" : "clawcut-native",
);
const byName = (a, b) => a.name.localeCompare(b.name);

test("native startup isolates its worker and removes a failed session before advertising MCP", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "Blood startup "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const launcher = app ? path.join(app, "Contents/MacOS/Clawcut Blood") : executable;
  const run = (...args) =>
    spawnSync(launcher, args, {
      cwd: dir,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        HOME: dir,
        TMPDIR: dir,
        TMP: dir,
        TEMP: dir,
        CLAWCUT_STUDIO_HOME: path.join(dir, "settings"),
        CLAWCUT_SESSION: dir,
        PYTHONPATH: dir,
      },
    });
  await fs.writeFile(path.join(dir, "backend.py"), 'raise RuntimeError("wrong backend")');
  assert.match(run("--help").stdout, /--connect/);
  assert.equal(run("--import", "--connect").status, 2);
  // Creation succeeds before the missing local import fails. No display needed.
  const failed = run("New project", "--new", "--connect", "--import", "missing.png");
  assert.equal(failed.status, 1, failed.error?.message);
  assert.equal(failed.stdout, "");
  const manifest = path.join(dir, "New project/project.json");
  assert.equal(JSON.parse(await fs.readFile(manifest, "utf8")).version, 1);
  assert.ok(!(await fs.readdir(dir)).some((name) => name.startsWith("clawcut-studio-")));
  assert.ok((await fs.stat(path.join(dir, "backend.py"))).isFile());
});

test("native stdio matches the complete editor tool contract in isolation", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawcut-contract-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, "input.json"), "{}");
  const metadata = "io.modelcontextprotocol/protocolVersion";
  const revision = "65e6c44e-1da9-4e31-a53b-1e257aa9e479";
  const tools = catalog(true);
  const requests = [
    ["initialize", { protocolVersion: "2025-06-18", capabilities: {} }],
    ["server/discover", { _meta: { [metadata]: "2026-07-28" } }],
    ["tools/list", {}],
    ["ping", { _meta: { [metadata]: "2000-01-01" } }],
    ["tools/call", { name: "request_action", arguments: { revision, action: "play" } }],
    [
      "tools/call",
      {
        name: "propose_edits",
        arguments: { revision, edits: [{ op: "remove", id: "c", fresh: "x" }] },
      },
    ],
    ["tools/call", { name: "request_action", arguments: { revision, action: "approve" } }],
    ...tools.map(({ name }) => [
      "tools/call",
      { name, arguments: { revision, privateField: "denied" } },
    ]),
  ];
  const input =
    requests
      .map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params }))
      .join("\n") + "\n";
  const run = spawnSync(executable, ["--mcp", dir], {
    input,
    encoding: "utf8",
    cwd: dir,
    env: { PATH: dir, HOME: dir },
    timeout: 10_000,
  });
  assert.equal(run.status, 0, run.error?.message ?? run.stderr);
  const results = run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    results.map((r) => r.id),
    requests.map((_, i) => i),
  );
  assert.equal(results[0].result.serverInfo.name, "clawcut-editor");
  assert.equal(results[0].result.protocolVersion, "2025-06-18");
  assert.equal(results[1].result.resultType, "complete");
  assert.equal(results[1].result.cacheScope, "private");
  assert.deepEqual(results[1].result.supportedVersions, ["2026-07-28"]);
  assert.deepEqual(results[2].result.tools.sort(byName), tools.sort(byName));
  assert.equal(results[3].error.code, -32_022);
  assert.equal(results[4].result.isError, true);
  assert.match(results[4].result.content[0].text, /Read the current editor state/);
  for (const entry of results.slice(5)) {
    assert.equal(entry.error?.code, -32_602, JSON.stringify(entry));
  }
  assert.deepEqual(await fs.readdir(dir), ["input.json"]);
});
