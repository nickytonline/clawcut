// Opt-in. Exercise the production image, policy, OpenClaw, MCP and OCSF stream.
// Only Ollama's two HTTP responses are scripted so CI needs no weights or keys.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createProjectAgent } from "../desktop/openclaw.mjs";
import { networkToolName } from "../desktop/media-mcp.mjs";
import { projectLog } from "../desktop/project-log.mjs";
import { context, empty } from "../out/model.js";

const exact = { host: "example.com", includeSubdomains: false };
const project = empty("Integration");
for (const [title, domains, allowed, blocked] of [
  ["default deny", [], [], ["example.com"]],
  ["exact host", [exact], ["example.com"], ["www.example.com"]],
  [
    "include subdomains",
    [{ ...exact, includeSubdomains: true }],
    ["example.com", "www.example.com"],
    ["example.org"],
  ],
]) {
  test(title, { timeout: 360_000 }, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "clawcut-integration-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    let domain;
    const model = "integration:local";
    const original = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, options) => {
      if (url === "http://127.0.0.1:11434/api/tags") {
        return Response.json({ models: [{ name: model }] });
      }
      if (url === "http://127.0.0.1:11434/v1/chat/completions") {
        const content = JSON.stringify({ tool: networkToolName, arguments: { domain } });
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
    for (domain of [...allowed, ...blocked]) {
      const question = "Check network access to " + domain;
      const events = log.request();
      events.record("Clawcut", "request.started", "Received", {}, "info", { prompt: question });
      const { requestId } = log.entries[0];
      const result = await agent.ask(context(project, question, 0), false, model, {
        project,
        question,
        signal: t.signal,
        log: events,
      });
      const turn = log.entries.filter((e) => e.requestId === requestId);
      assert(turn.some((e) => e.event === "tool.called" && e.operation === networkToolName));
      assert(turn.some((e) => e.event === "check.started"));
      if (allowed.includes(domain)) {
        assert.match(result.answer, /HTTP [23]\d\d/);
        assert(turn.some((e) => e.event === "check.completed"));
        assert(!turn.some((e) => e.event === "policy.denied"));
      } else {
        assert.match(result.answer, /OpenShell denied/);
        const decision = turn.find((e) => e.event === "policy.denied" && e.source === "OpenShell");
        assert(decision, "Missing verified denial");
        assert.equal(log.detail(decision.detailId).prompt, question);
        assert(log.openShell().lines.some((row) => row.denied && row.line.includes(domain)));
      }
      assert(!JSON.stringify(log.snapshot(false, false)).includes(domain));
    }
    assert.equal(log.entries.filter((e) => e.event === "agent.ready").length, 1);
    assert(
      log.entries.some((e) => e.event === "probe.denied" && ["EACCES", "EPERM"].includes(e.reason)),
    );
    assert.equal(await agent.check(), true);
    assert(log.entries.some((e) => e.event === "policy.denied" && e.target?.endsWith(".invalid")));
  });
}
