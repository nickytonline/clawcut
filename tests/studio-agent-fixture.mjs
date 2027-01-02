// CLI protocol fixture only. No sandbox or project content is executed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const dir = import.meta.dirname;
const mode = fs.readFileSync(path.join(dir, "mode"), "utf8");
// stdout is the worker's private RPC pipe. Never log the per-run bearer
// values to a terminal, even when invoked outside the test harness.
assert.ok(fs.fstatSync(1).isFIFO() || fs.fstatSync(1).isSocket());
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const args = process.argv.slice(6);
const record = (event) => fs.appendFileSync(path.join(dir, "calls"), `${event} `);
assert.equal(process.env.CLAWCUT_PROJECT, undefined);
assert.equal(process.env.CLAWCUT_AGENT_MODEL, undefined);
assert.equal(process.env.OPENAI_API_KEY, undefined);
record(args[1]);
switch (args[1]) {
  case "create":
    assert.ok(args.includes("--no-auto-providers") && args.includes("--no-keep"));
    assert.match(
      fs.readFileSync(args[args.indexOf("--policy") + 1], "utf8"),
      /network_policies: \{\}/,
    );
    break;
  case "get":
    send({
      scope: "sandbox",
      status: "effective",
      policy_source: "sandbox",
      policy: {
        landlock: { compatibility: "hard_requirement" },
        process: { run_as_user: "1000", run_as_group: "1000" },
        filesystem_policy: {
          include_workdir: false,
          read_only: ["/usr"],
          read_write: ["/sandbox"],
        },
        network_policies: mode === "open" ? { widened: {} } : {},
      },
    });
    break;
  case "exec": {
    assert.equal(args.at(-1), "/usr/local/lib/clawcut-bridge.mjs");
    const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await input.next()).value);
    send({ denied: mode === "probe" ? "ENOENT" : "EACCES" });
    const { config, port } = await read();
    record("setup");
    assert.equal(port, 18291);
    const media = config.mcp.servers.media.headers.Authorization;
    const model = `Bearer ${config.models.providers.clawcut.apiKey}`;
    assert.ok(media !== model);
    send({ ready: true });
    let updates = 0;
    for (;;) {
      const message = await read();
      if (message.skills) {
        updates++;
        if (updates === 1 && mode !== "subscription") {
          assert.deepEqual(message.skills, [
            {
              name: "framing",
              description: "Framing",
              instructions: "# Framing\nKeep the chart visible.",
              automatic: false,
            },
          ]);
        } else {
          assert.deepEqual(message.skills, []);
        }
        continue;
      }
      const { turn } = message;
      const post = async (route, body, auth = media) => {
        const id = randomUUID();
        send({ turn, id, path: route, auth, body: JSON.stringify(body) });
        const result = await read();
        assert.equal(result.id, id);
        return result.body;
      };
      const rpc = (method, params = {}) => post("/mcp", { id: 1, jsonrpc: "2.0", method, params });
      const complete = async (body) => {
        const sse = await post("/v1/chat/completions", body, model);
        assert.match(sse, /data: \[DONE\]/);
        return JSON.parse(sse.split("\n")[0].slice(6)).choices[0].delta;
      };
      const list = JSON.parse(await rpc("tools/list")).result.tools;
      const tools = list.map(({ name }) => ({ function: { name: `media__${name}` } }));
      assert.deepEqual(tools.map((tool) => tool.function.name).sort(), config.tools.allow.sort());
      if (mode === "missing") tools.pop();
      const choice = await complete({ tools, messages: [{ content: "untrusted guest text" }] });
      if (choice.tool_calls) {
        const { name, arguments: raw } = choice.tool_calls[0].function;
        await rpc("tools/call", { name: name.slice(7), arguments: JSON.parse(raw) });
        await complete({});
      }
      send({ turn, content: choice.content ?? "untrusted guest text" });
    }
  }
  case "delete":
    break;
  default:
    assert.fail("Unexpected command");
}
