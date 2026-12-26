import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { projectLog, watchDenials } from "./project-log.mjs";

// Windows cannot launch a shebang script. Keep the real child processes.
vi.mock("node:child_process", async (original) => {
  const child = await original();
  return {
    ...child,
    execFile: Object.assign(() => {}, {
      [promisify.custom]: (file, args, options) =>
        promisify(child.execFile)(process.execPath, [file, ...args], options),
    }),
    spawn: (file, args, options) => child.spawn(process.execPath, [file, ...args], options),
  };
});

const url = new URL("https://example.org/page");
const pid = "128";
let dir, controller, log, check;

// The stand-in CLI tails a file for "logs". For "exec" it runs guest.cjs.
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "clawcut-denials-"));
  const cli = path.join(dir, "openshell.cjs");
  await writeFile(path.join(dir, "log"), "");
  await writeFile(
    cli,
    `const fs = require("node:fs");
const file = __dirname + "/log";
if (process.argv.includes("logs")) {
  let sent = 0;
  setInterval(() => {
    const text = fs.readFileSync(file, "utf8");
    process.stdout.write(text.slice(sent));
    sent = text.length;
  }, 5);
} else require(__dirname + "/guest.cjs");`,
  );
  controller = new AbortController();
  log = projectLog("session");
  check = watchDenials(cli, "https://localhost:1", "alpha", {}, controller.signal, log);
});
afterEach(async () => {
  controller.abort();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const guest = (code) =>
  writeFile(path.join(dir, "guest.cjs"), `process.stderr.write("${pid}\\n");${code}`);
const line = (text) =>
  "[" + (Date.now() / 1000).toFixed(3) + "] [sandbox] [OCSF ] [ocsf] " + text + "\n";
const print = (...lines) => appendFile(path.join(dir, "log"), lines.map(line).join(""));
const end = (id = pid) => `PROC:TERMINATE [INFO] /usr/bin/bash(${id}) [exit:0]`;
const refused = "NET:REFUSE [MED] DENIED example.org [reason:policy_dns_ineligible]";
const blocked =
  "NET:OPEN [MED] DENIED /usr/local/bin/node(128) -> example.org:443 [policy:- engine:opa] [reason:transparent_tcp_policy_denied]";
const web = (signal = controller.signal) =>
  check(log.request(), url.hostname, url, { asset: false, signal });
const events = () => log.entries.map((entry) => entry.event);
const received = (text) =>
  vi.waitFor(() => expect(log.openShell().lines.some((row) => row.line.includes(text))).toBe(true));

// The request deadlines are 8 and 16 seconds. These tests keep the default
// 5 second limit, so returning only at the deadline fails them.
it.each([
  ["a refused connection", ""],
  ["a dropped connection", "setTimeout(() => {}, 50);"],
  ["a server that never answers", "setTimeout(() => {}, 700);"],
])("reports %s when the log reaches the end of the process", async (_name, code) => {
  await guest(code);
  const result = web();
  await print(end());
  expect(await result).toBe(false);
  expect(events()).toEqual(["web.unverified", "web.started"]);
});

it("reports a failed network check without waiting for the deadline", async () => {
  await guest("");
  const result = check(log.request(), url.hostname);
  await print(end());
  expect(await result).toBe(false);
  expect(events()[0]).toBe("check.unverified");
});

it("reports a denial logged before the process exits", async () => {
  await guest("setTimeout(() => {}, 300);");
  const result = web();
  await print(refused, blocked, end());
  expect(await result).toBe(url.hostname);
  expect(events()).toEqual(["policy.denied", "policy.denied", "web.started"]);
});

it("identifies a non-public DNS denial without leaking the destination into structured logs", async () => {
  await guest("");
  const result = web();
  const denial = "NET:REFUSE [MED] DENIED example.org [reason:policy_dns_no_valid_address]";
  await print(denial, end());
  expect(await result).toEqual({ error: "non-public" });
  expect(log.entries[0]).toMatchObject({
    source: "OpenShell",
    event: "policy.denied",
    operation: "NET:REFUSE",
    requestId: log.entries[1].requestId,
    reason: "policy_dns_no_valid_address",
    message: expect.stringContaining("non-public IP"),
  });
  expect(JSON.stringify(log.snapshot(false, false))).not.toContain(url.hostname);
  expect(log.openShell().lines.find((row) => row.denied)).toMatchObject({
    line: expect.stringContaining(denial),
    explanation: expect.stringContaining("non-public IP"),
  });
});

it("keeps a confirmed denial when the command then fails", async () => {
  await guest("setTimeout(() => process.exit(1), 500);");
  const result = web();
  await print(refused, blocked);
  expect(await result).toBe(url.hostname);
  expect(events()).not.toContain("web.unverified");
});

it("waits for a denial that the log delivers after the process exits", async () => {
  await guest("");
  let settled = false;
  const result = web().finally(() => (settled = true));
  // Another process ending says nothing about this request.
  await print(end("73"));
  await received("bash(73)");
  await delay(1000);
  expect(settled).toBe(false);
  await print(blocked, end());
  expect(await result).toBe(url.hostname);
  expect(events()).not.toContain("web.unverified");
});

it("still records and links a denial that arrives after the result", async () => {
  await guest("");
  const result = web();
  await print(end());
  expect(await result).toBe(false);
  const { requestId } = log.entries[0];
  await print(blocked);
  await vi.waitFor(() => expect(events()[0]).toBe("policy.denied"));
  expect(log.entries[0]).toMatchObject({ requestId, reason: "transparent_tcp_policy_denied" });
});

it("stops waiting when the request is cancelled", async () => {
  await guest("");
  const request = new AbortController();
  const result = web(request.signal);
  await delay(1000);
  request.abort();
  expect(await result).toBe(false);
  await guest("process.stdout.write(JSON.stringify({ status: 204 }));");
  expect(await web()).toEqual({ status: 204 });
});

it("rejects a second request during the wait without disturbing the first", async () => {
  await guest("");
  const result = web();
  await expect(web()).rejects.toThrow("already running");
  await print(blocked, end());
  expect(await result).toBe(url.hostname);
});

it("returns a response without waiting for the log", async () => {
  await guest("process.stdout.write(JSON.stringify({ status: 204 }));");
  expect(await web()).toEqual({ status: 204 });
  await guest('console.log("200");');
  expect(await check(log.request(), url.hostname)).toBe(200);
  expect(log.openShell().lines).toEqual([]);
});
