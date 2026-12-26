// Opt-in. Exercise the production image, policy, OpenClaw, MCP and OCSF stream.
// Only Ollama's two HTTP responses are scripted so CI needs no weights or keys.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadSkills, updateSkills } from "../desktop/project-skills.mjs";
import { createProjectAgent, resolveOpenShell } from "../desktop/openclaw.mjs";
import { agentImage } from "../desktop/openshell-config.mjs";
import { imageToolName, networkToolName } from "../desktop/media-mcp.mjs";
import { runEditorAgent } from "../desktop/agent-loop.mjs";
import { projectWeb } from "../desktop/web.mjs";
import { networkGrants } from "../desktop/network-grants.mjs";
import { siteAccess } from "../desktop/site-access.mjs";
import { saveNetwork } from "../desktop/project-network.mjs";
import { projectLog } from "../desktop/project-log.mjs";
import { context, empty } from "../out/model.js";
import { webIntent } from "../out/domains.js";

const exact = { host: "example.com", includeSubdomains: false };
const imageHost = "raw.githubusercontent.com";
const project = empty("Integration");
test("public IP egress", { timeout: 180_000 }, async (t) => {
  // sslip.io returns the address encoded in the hostname. Only the initial
  // redirect response is synthetic. Both targets use real OpenShell DNS.
  const local = "127-0-0-1.sslip.io";
  const privateHost = "10-0-0-1.sslip.io";
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "clawcut-egress-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".clawcut"));
  const user = path.join(root, "user");
  const network = await saveNetwork(root, user, [
    exact,
    { ...exact, host: local },
    { ...exact, host: privateHost },
  ]);
  const log = projectLog(randomUUID());
  const agent = createProjectAgent(root, log, network.domains);
  t.after(async () => {
    await agent.close();
    assert(!log.entries.some((entry) => entry.event === "cleanup.failed"));
  });
  while (agent.status() === "starting") {
    await delay(100, undefined, { signal: t.signal });
  }
  assert.equal(agent.status(), "ready");
  const real = agent.web;
  t.mock.method(agent, "web", (events, url, asset, signal) =>
    url.hostname === exact.host
      ? { location: "https://" + privateHost + "/asset.png" }
      : real(events, url, asset, signal),
  );
  const session = { root, agent, network, log };
  const dispatch = projectWeb(
    () => session,
    () => user,
    () => assert.fail("Unexpected content"),
  );
  for (const [source, target] of [
    [local, local],
    [exact.host, privateHost],
  ]) {
    await assert.rejects(
      dispatch(session, webIntent("Read https://" + source), t.signal),
      /non-public IP/,
    );
    const denial = log.entries.find((entry) => entry.event === "policy.denied");
    const start = log.entries.find((entry) => entry.event === "web.started");
    assert.equal(denial.requestId, start.requestId);
    assert.equal(denial.reason, "policy_dns_no_valid_address");
    assert.equal(denial.operation, "NET:REFUSE");
    assert.match(denial.message, /non-public IP/);
    const rows = log.openShell().lines;
    assert(
      rows.some(
        ({ denied, line }) =>
          denied && line.includes("DENIED " + target + " [reason:policy_dns_no_valid_address]"),
      ),
    );
    assert(!rows.some(({ line }) => line.includes("Policy DNS mapped " + target)));
    assert(!JSON.stringify(log.snapshot(false, false)).includes(target));
  }
  assert.equal(agent.web.mock.callCount(), 3);
});

test("global assets through OpenClaw MCP", { timeout: 180_000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "clawcut-global-mcp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = projectLog(randomUUID());
  const agent = createProjectAgent(root, log);
  t.after(() => agent.close());
  const original = globalThis.fetch;
  const model = "integration:local";
  const asset = { id: randomUUID(), kind: "video", frames: 30, name: "Stinger" };
  const calls = [
    { tool: "media__list_global_assets", arguments: {} },
    { tool: "media__propose_global_import", arguments: { assetId: asset.id } },
  ];
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url === "http://127.0.0.1:11434/api/tags") {
      return Response.json({ models: [{ name: model }] });
    }
    if (url === "http://127.0.0.1:11434/v1/chat/completions") {
      if (calls.length === 1) {
        assert(options.body.includes(asset.id));
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify(calls.shift()) } }] });
    }
    assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/(mcp|v1\/chat\/completions)$/);
    return original(url, options);
  });
  const question = "Import my stinger from Global assets";
  const options = { project, question, signal: t.signal, planner: true, log: log.request() };
  const result = await runEditorAgent(context(project, question, 0), options, {
    ask: (prompt) => agent.ask(prompt, false, model, options),
    listGlobals: async () => [asset],
    status: () => {},
  });
  assert.deepEqual(result.globalAsset, asset);
  assert.deepEqual(result.edits, []);
  assert.deepEqual(project.assets, []);
});

test("web selection through OpenClaw MCP", { timeout: 240_000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "clawcut-web-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = projectLog(randomUUID());
  const agent = createProjectAgent(root, log);
  t.after(() => agent.close());
  const original = globalThis.fetch;
  const model = "integration:local";
  let tool = "media__discover_web_assets";
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url === "http://127.0.0.1:11434/api/tags") {
      return Response.json({ models: [{ name: model }] });
    }
    if (url === "http://127.0.0.1:11434/v1/chat/completions") {
      assert(!options.body.includes("nickyt.co"));
      const content = JSON.stringify({ tool, arguments: {} });
      return Response.json({ choices: [{ message: { content } }] });
    }
    assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/(mcp|v1\/chat\/completions)$/);
    return original(url, options);
  });
  const { prompt } = webIntent("grab all the images from the main page of nickyt.co");
  const ask = () => agent.ask(prompt, false, model, { signal: t.signal });
  assert.deepEqual(await ask(), { webTool: "discover_web_assets" });
  assert(log.entries.some((e) => e.event === "tool.called" && e.operation === tool));
  tool = "none";
  assert.deepEqual(await ask(), { webTool: "none" });
});

for (const [title, domains, allowed, blocked] of [
  ["default deny", [], [], ["example.com"]],
  ["exact host", [exact], ["example.com"], ["www.example.com"]],
  [
    "include subdomains",
    [
      { ...exact, includeSubdomains: true },
      { host: imageHost, includeSubdomains: false },
    ],
    ["example.com", "www.example.com"],
    ["example.org"],
  ],
]) {
  test(title, { timeout: 360_000 }, async (t) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "clawcut-integration-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    let decision;
    const model = "integration:local";
    const original = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, options) => {
      if (url === "http://127.0.0.1:11434/api/tags") {
        return Response.json({ models: [{ name: model }] });
      }
      if (url === "http://127.0.0.1:11434/v1/chat/completions") {
        const content = JSON.stringify(decision);
        return Response.json({ choices: [{ message: { content } }] });
      }
      assert.match(String(url), /^http:\/\/127\.0\.0\.1:\d+\/(mcp|v1\/chat\/completions)$/);
      return original(url, options);
    });
    const log = projectLog(randomUUID());
    const agent = createProjectAgent(root, log, domains);
    t.after(async () => {
      await agent.close();
      assert(!log.entries.some((e) => e.event === "cleanup.failed"), "Sandbox cleanup failed");
    });
    async function ask(question, tool, args, stageImage, networkRequest) {
      decision = { tool, arguments: args };
      const events = log.request();
      events.record("Clawcut", "request.started", "Received", {}, "info", { prompt: question });
      const { requestId } = log.entries[0];
      const result = await agent.ask(context(project, question, 0), false, model, {
        project,
        question,
        signal: t.signal,
        log: events,
        stageImage,
        networkRequest,
      });
      const turn = log.entries.filter((e) => e.requestId === requestId);
      assert(turn.some((e) => e.event === "tool.called" && e.operation === tool));
      return { result, turn };
    }
    for (const domain of [...allowed, ...blocked]) {
      const question = "Check network access to " + domain;
      const { result, turn } = await ask(question, networkToolName, { domain });
      assert(turn.some((e) => e.event === "check.started"));
      if (allowed.includes(domain)) {
        assert.match(result.answer, /HTTP [23]\d\d/);
        assert(turn.some((e) => e.event === "check.completed"));
        assert(!turn.some((e) => e.event === "policy.denied"));
      } else {
        assert.match(result.answer, /Network check blocked/);
        const decision = turn.find((e) => e.event === "policy.denied" && e.source === "OpenShell");
        assert(decision, "Missing verified denial");
        assert.equal(log.detail(decision.detailId).prompt, question);
        assert(log.openShell().lines.some((row) => row.denied && row.line.includes(domain)));
      }
      assert(!JSON.stringify(log.snapshot(false, false)).includes(domain));
    }
    // Exercise the guest GET directly, independently of the broker's early
    // rejection. The host fetch stub above permits only loopback traffic.
    for (const host of [...allowed, ...blocked]) {
      const target = new URL("https://" + host);
      const result = await agent.web(log.request(), target, false, t.signal);
      if (allowed.includes(host)) {
        assert(result.data || result.location, "Expected an HTTPS response from " + host);
      } else {
        assert.equal(result, host, "Expected a matching OpenShell denial for " + host);
      }
    }
    if (title === "include subdomains") {
      // An allowed host that cannot resolve is a plain failure. OpenShell's log
      // must settle it before the deadlines of 16 and 8 seconds.
      const missing = "clawcut-missing-" + randomUUID().slice(0, 8) + ".example.com";
      const started = performance.now();
      const target = new URL("https://" + missing);
      assert.equal(await agent.web(log.request(), target, false, t.signal), false);
      assert(performance.now() - started < 3000, "A failed web request waited for its deadline");
      assert(log.entries.some((e) => e.event === "web.unverified"));
      const { result, turn } = await ask("Check network access to " + missing, networkToolName, {
        domain: missing,
      });
      assert.match(result.answer, /unverified/);
      const check = turn.find((e) => e.event === "check.unverified");
      const start = turn.find((e) => e.event === "check.started");
      assert(check.time - start.time < 3000, "A failed network check waited for its deadline");
      assert(!turn.some((e) => e.event === "policy.denied"));
      // A quick failure must never hide a denial, however often it is repeated.
      for (let i = 0; i < 10; i++) {
        const denied = new URL("https://" + blocked[0]);
        assert.equal(await agent.web(log.request(), denied, false, t.signal), blocked[0]);
      }
    }
    // Exercise the same image URL in different real sandboxes. No desktop
    // fetch is permitted by the loopback assertion in the provider stub.
    const href = "https://" + imageHost + "/github/explore/main/topics/nodejs/nodejs.png";
    const question = "Add this image " + href + " to our assets";
    let received;
    const download = () =>
      ask(question, imageToolName, {}, (url, data) => {
        assert.equal(url.href, href);
        received = Buffer.from(data, "base64");
        return true;
      });
    const imageAllowed = domains.some((d) => d.host === imageHost);
    let { result, turn } = await download();
    // GitHub's file server sometimes returns a temporary 5xx. Any other failure
    // stands, and so does any response from a host the sandbox should block.
    for (const wait of imageAllowed ? [5_000, 15_000, 30_000] : []) {
      if (!/returned HTTP 5\d\d\./.test(result.answer)) {
        break;
      }
      await delay(wait, undefined, { signal: t.signal });
      ({ result, turn } = await download());
    }
    assert(turn.some((e) => e.event === "download.started"));
    if (imageAllowed) {
      assert.match(result.answer, /ready for review/);
      assert.equal(received.subarray(1, 4).toString(), "PNG");
      assert(turn.some((e) => e.event === "download.completed"));
    } else {
      assert.equal(received, undefined);
      assert.match(result.answer, /Image download blocked/);
      const denial = turn.find((e) => e.event === "policy.denied" && e.source === "OpenShell");
      assert(denial);
      assert.equal(log.detail(denial.detailId).prompt, question);
      assert(log.openShell().lines.some((row) => row.denied && row.line.includes(imageHost)));
    }
    assert(!JSON.stringify(log.snapshot(false, false)).includes(imageHost));
    assert.equal(log.entries.filter((e) => e.event === "agent.ready").length, 1);
    assert(
      log.entries.some((e) => e.event === "probe.denied" && ["EACCES", "EPERM"].includes(e.reason)),
    );
    assert.equal(await agent.check(), true);
    assert(log.entries.some((e) => e.event === "policy.denied" && e.target?.endsWith(".invalid")));
    if (title === "default deny") {
      // Exercise approval after a real OpenClaw tool turn. The original
      // image request was refused above. Only this single retry may fetch.
      await mkdir(path.join(root, ".clawcut"), { recursive: true });
      const user = path.join(root, "user");
      const session = { root, agent, log, network: await saveNetwork(root, user, []) };
      const grants = networkGrants(session);
      t.after(() => grants.close());
      const web = projectWeb(
        () => session,
        () => user,
      );
      const networkRequest = (url, method, fetch) =>
        web(
          session,
          { name: "import_web_asset", arguments: { url: url.href } },
          t.signal,
          log.request(),
          { agent: true, method, fetch },
        );
      const retry = ask(
        question,
        imageToolName,
        {},
        (url, data) => {
          assert.equal(url.href, href);
          received = Buffer.from(data, "base64");
          return true;
        },
        networkRequest,
      );
      while (!grants.prompt) {
        const early = await Promise.race([retry, delay(100, undefined, { signal: t.signal })]);
        assert.equal(early, undefined, "Image request completed without review");
      }
      assert.equal(grants.prompt.url, href);
      assert.equal(grants.prompt.method, "GET");
      assert.equal(received, undefined);
      await grants.decide({
        id: "integration",
        token: grants.prompt.token,
        choice: "once",
        wholeHost: false,
      });
      const approved = await retry;
      assert.match(approved.result.answer, /ready for review/);
      assert.equal(received.subarray(1, 4).toString(), "PNG");
      assert.equal(await agent.web(log.request(), new URL(href), true, t.signal), imageHost);
    }
  });
}

test(
  "OpenClaw matches the agent image tag and discovers approved project and built-in skills",
  { timeout: 360_000 },
  async (t) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "clawcut-workspace-")));
    t.after(() => rm(root, { recursive: true, force: true }));
    const data = path.join(root, "user");
    await mkdir(path.join(root, ".clawcut"));
    const folder = path.join(root, "skills", "fixture-project");
    await mkdir(folder, { recursive: true });
    await writeFile(
      path.join(folder, "SKILL.md"),
      "---\nname: fixture-project\ndescription: Review pacing\n---\nReport the duration.",
    );
    const items = await loadSkills(root, data);
    const builtins = items
      .filter((item) => item.builtIn)
      .map((item) => item.name)
      .sort();
    const log = projectLog(randomUUID());
    const agent = createProjectAgent(root, log);
    t.after(() => agent.close());
    agent.setSkills(items);
    while (agent.status() === "starting") {
      await delay(100, undefined, { signal: t.signal });
    }
    assert.equal(agent.status(), "ready");
    const sandbox = log.entries.find((entry) => entry.event === "probe.denied").sandbox;
    const cli = await resolveOpenShell(root);
    async function openclaw(...args) {
      const { stdout } = await promisify(execFile)(
        cli,
        [
          "--gateway-endpoint",
          process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670",
          "sandbox",
          "exec",
          "-n",
          sandbox,
          "--no-tty",
          "--no-login-shell",
          "--timeout",
          "40",
          "--",
          "/usr/bin/env",
          "HOME=/sandbox",
          "TMPDIR=/sandbox",
          "OPENCLAW_HOME=/sandbox",
          "OPENCLAW_STATE_DIR=/sandbox",
          "OPENCLAW_CONFIG_PATH=/sandbox/openclaw.json",
          "/usr/local/bin/openclaw",
          ...args,
        ],
        { timeout: 45000, signal: t.signal },
      );
      return stdout.trim();
    }
    // Local rebuilds may append a suffix to the upstream release.
    assert.equal(await openclaw("--version", "--json"), agentImage.split(":")[1].split("-")[0]);
    async function discovered() {
      const result = JSON.parse(await openclaw("skills", "list", "--json"));
      assert.equal(result.workspaceDir, "/sandbox");
      return result.skills
        .filter(
          (skill) =>
            (skill.name === "fixture-project" || builtins.includes(skill.name)) &&
            skill.source === "openclaw-workspace" &&
            skill.eligible,
        )
        .map((skill) => skill.name)
        .sort();
    }
    assert.deepEqual(await discovered(), builtins);
    const item = items.find((entry) => entry.name === "fixture-project");
    agent.setSkills(await updateSkills(root, data, { action: "approve", item }));
    assert.deepEqual(await discovered(), [...builtins, "fixture-project"].sort());
    await writeFile(
      path.join(root, "skills", "fixture-project", "SKILL.md"),
      "Changed instructions",
    );
    agent.setSkills(await loadSkills(root, data));
    assert.deepEqual(await discovered(), builtins);
  },
);

test(
  "one-shot grants allow one exact GET, deny a sibling and restore NET:REFUSE",
  { timeout: 360_000 },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "clawcut-once-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const log = projectLog(randomUUID());
    const agent = createProjectAgent(root, log);
    t.after(() => agent.close());
    while (agent.status() === "starting") {
      await delay(100, undefined, { signal: t.signal });
    }
    assert.equal(agent.status(), "ready");
    const sandbox = log.openShell().sandbox;
    const target = new URL("https://example.com/");
    const request = (url) => agent.web(log.request(), url, false, t.signal);
    const once = { url: target.href, method: "GET", token: randomUUID() };
    await agent.withOnce([], [], once, async () => {
      const sibling = await request(new URL("/other", target));
      assert.equal(sibling?.status, 403, "Expected a path-specific OpenShell refusal");
      const exact = await request(target);
      assert(exact.data, "Expected the permitted HTTPS response");
    });
    assert.equal(await request(target), target.hostname);
    assert.equal(log.openShell().sandbox, sandbox);
    // A live policy update can roll the earlier HTTP denial out of the
    // 200-line raw log. Check the structured decision for this sandbox.
    assert(
      log.entries.some(
        (entry) =>
          entry.sandbox === sandbox &&
          entry.event === "policy.denied" &&
          entry.operation === "HTTP:GET",
      ),
    );
    assert(
      log
        .openShell()
        .lines.some(
          ({ line, denied }) =>
            denied && line.includes("NET:REFUSE") && line.includes(target.hostname),
        ),
    );

    await assert.rejects(
      agent.withOnce([], [], once, async () => {
        throw new Error("request cancelled");
      }),
      /request cancelled/,
    );
    assert.equal(await request(target), target.hostname, "cancelled request left no grant");
    assert.equal(log.openShell().sandbox, sandbox);
    const scoped = [{ ...exact, includeSubdomains: true, pathPrefix: "/existing" }];
    const subdomain = new URL("https://www.example.com/");
    const session = [
      { host: subdomain.hostname, includeSubdomains: false, pathPrefix: "/session" },
    ];
    await agent.setNetwork(scoped, session);
    await agent.withOnce(scoped, session, { ...once, url: subdomain.href }, async () => {
      assert((await request(subdomain)).data);
      assert.equal((await request(new URL("/other", subdomain))).status, 403);
    });
    assert.equal((await request(subdomain)).status, 403);
    for (const path of ["/existing/file", "/session/file"]) {
      assert.equal((await request(new URL(path, subdomain))).status, 404);
    }
    assert.equal(log.openShell().sandbox, sandbox);
  },
);
test("public IP egress with an explicit site exception", { timeout: 180_000 }, async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "clawcut-site-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".clawcut"));
  const user = path.join(root, "user");
  const log = projectLog(randomUUID());
  const docker = async (...args) =>
    (await promisify(execFile)("docker", args, { timeout: 30_000 })).stdout.trim();
  // Disposable HTTP fixture on the private bridge. No host port is published.
  const id = await docker(
    "run",
    "--rm",
    "--detach",
    "--network",
    "bridge",
    "--entrypoint",
    "/usr/local/bin/node",
    agentImage,
    "-e",
    "require('http').createServer((req,res)=>{console.log(req.url);res.setHeader('Content-Type','image/png');res.end('fixture')}).listen(3000,'0.0.0.0');setTimeout(()=>process.exit(),200000)",
  );
  t.after(() => docker("stop", "--time", "1", id));
  const ip = await docker(
    "inspect",
    "--format",
    "{{.NetworkSettings.Networks.bridge.IPAddress}}",
    id,
  );
  const href = "http://" + ip + ":3000/demo.png";
  const network = await saveNetwork(root, user, [exact]);
  const agent = createProjectAgent(root, log, network.domains);
  t.after(() => agent.close());
  while (agent.status() === "starting") await delay(100, undefined, { signal: t.signal });
  assert.equal(agent.status(), "ready");
  const s = { agent, network, log, root };
  const sites = siteAccess(s);
  t.after(() => sites.close());
  const web = projectWeb(
    () => s,
    () => user,
  );
  const invoke = () =>
    web(s, webIntent("Import web asset " + href), t.signal, log.request(), {
      agent: true,
      requested: href,
    });
  for (const choice of ["once", "deny"]) {
    const result = invoke();
    const completion = choice === "deny" ? assert.rejects(result, /Access denied/) : result;
    while (!sites.prompt)
      await Promise.race([
        delay(50, undefined, { signal: t.signal }),
        result.then(() => assert.fail("Missing prompt")),
      ]);
    assert.equal(sites.prompt.address, ip);
    sites.decide({ id: "test", token: sites.prompt.token, choice });
    const asset = await completion;
    if (choice === "once") assert.equal(Buffer.from(asset.data, "base64").toString(), "fixture");
  }
  // Test revocation in the actual guest, independent of the desktop prompt.
  const { stdout } = await promisify(execFile)(
    await resolveOpenShell(root),
    [
      "--gateway-endpoint",
      process.env.CLAWCUT_OPENSHELL_GATEWAY ?? "https://localhost:17670",
      "sandbox",
      "exec",
      "-n",
      log.openShell().sandbox,
      "--no-tty",
      "--no-login-shell",
      "--timeout",
      "12",
      "--",
      "/usr/local/bin/node",
      "-e",
      "fetch(process.argv[1],{signal:AbortSignal.timeout(5000)}).then(r=>console.log(r.status)).catch(e=>console.log(e.name))",
      href,
    ],
    { timeout: 20000 },
  );
  assert.match(stdout.trim(), /^(TypeError|403)$/);
  assert.equal(await docker("logs", id), "/demo.png");
  assert((await agent.web(log.request(), new URL("https://example.com/"), false, t.signal)).data);
});
