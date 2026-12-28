import { it, expect } from "vite-plus/test";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { testClient } from "../tests/mcp-client.mjs";
import { createInterface } from "node:readline";
import { parse } from "yaml";
import { listenEditor } from "./editor-mcp.mjs";
import { skillCatalog } from "./skill-mcp.mjs";
import { updateSkills, loadSkills } from "./project-skills.mjs";

it("serves approved skills over stdio with manifests, explicit sharing, content binding and project isolation", async () => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "sk-")));
  const user = path.join(home, "data");
  const make = async () => {
    const session = { id: randomUUID(), root: path.join(home, randomUUID()) };
    await fs.mkdir(path.join(session.root, ".clawcut"), { recursive: true });
    return session;
  };
  let active = await make();
  const original = active;
  const revision = randomUUID();
  const calls = [];
  const stop = await listenEditor(
    async (call) => {
      if (call.name === "get_editor_state") {
        return { revision };
      }
      calls.push(call);
      return { status: "pending_review" };
    },
    home,
    skillCatalog(() => active, user),
  );
  const child = spawn(testClient.command, testClient.args, {
    env: { HOME: home },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const rpc = async (method, params = {}) => {
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": {},
    };
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params: { _meta, ...params } }) + "\n",
    );
    const message = JSON.parse((await lines.next()).value);
    expect(message.id).toBe(id);
    return message;
  };
  const list = async () => (await rpc("skills/list")).result.skills;
  const tool = async (name, args = {}) =>
    (await rpc("tools/call", { name, arguments: args })).result;
  try {
    expect(
      (
        await rpc("server/discover", {
          _meta: { "io.modelcontextprotocol/protocolVersion": "2029-01-01" },
        })
      ).error.code,
    ).toBe(-32_022);
    const discovery = (await rpc("server/discover")).result;
    expect(discovery.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({});
    const [assembly, builtin, audio] = await list();
    expect(assembly.frontmatter.name).toBe("assemble-video");
    expect(assembly.frontmatter["disable-model-invocation"]).toBe(true);
    const resources = (await rpc("resources/list")).result.resources;
    expect(resources.map((r) => r.uri)).toContain(assembly.uri);
    const guide = (await rpc("resources/read", { uri: assembly.uri })).result.contents[0].text;
    expect(guide).toContain("propose_sequence");
    expect(guide).toContain("Never generate or run a custom assembly script");
    expect(audio.frontmatter.name).toBe("extract-audio");
    expect(builtin.frontmatter.name).toBe("clean-opening");
    const dir = path.join(active.root, "skills/inset");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      `---
name: inset
description: Inset picture
disable-model-invocation: true
metadata:
  clawcut-recipe: '{"version":1,"steps":[{"op":"layout","layout":"inset"}]}'
---
Inset · picture only
`,
    );
    const unapproved = (await loadSkills(active.root, user)).find((s) => s.name === "inset");
    const item = (
      await updateSkills(active.root, user, { action: "approve", item: unapproved })
    ).find((s) => s.name === "inset");
    expect(await list()).toEqual([assembly, builtin, audio]);
    await updateSkills(active.root, user, { action: "share", enabled: true, item });
    const entry = (await list()).find((i) => i.frontmatter.name === "inset");
    const { uri } = entry;
    expect((await rpc("skills/get", { uri })).result.skill).toEqual(entry);
    expect((await rpc("resources/list")).result.resources.map((r) => r.uri)).toContain(uri);
    const text = (await rpc("resources/read", { uri })).result.contents[0].text;
    expect(parse(text.split("---\n")[1])).toEqual(entry.frontmatter);
    const digest = "sha256:" + createHash("sha256").update(text).digest("hex");
    expect(entry.resources).toEqual([{ uri, digest, size: Buffer.byteLength(text) }]);
    expect(
      (await rpc("resources/read", { uri: uri.replace("SKILL.md", "../project.json") })).error,
    ).toBeTruthy();
    const args = { revision, uri, digest, clipId: "target" };
    expect((await tool("get_editor_state")).resultType).toBe("complete");
    expect((await tool("propose_skill", args)).isError).toBeFalsy();
    expect(calls).toEqual([
      {
        name: "propose_edits",
        arguments: { edits: [{ op: "layout", id: "target", layout: "inset" }] },
      },
    ]);
    active = await make();
    expect(await list()).toEqual([assembly, builtin, audio]);
    expect((await rpc("resources/read", { uri })).error).toBeTruthy();
    active = original;
    await updateSkills(active.root, user, { action: "share", enabled: false, item });
    expect((await rpc("skills/get", { uri })).error).toBeTruthy();
    await updateSkills(active.root, user, { action: "share", enabled: true, item });
    await fs.appendFile(path.join(active.root, "skills/inset/SKILL.md"), "Changed");
    expect((await rpc("resources/read", { uri })).error).toBeTruthy();
    await tool("get_editor_state");
    expect((await tool("propose_skill", args)).isError).toBe(true);
    expect(calls).toHaveLength(1);
  } finally {
    child.kill();
    await stop();
    await fs.rm(home, { recursive: true, force: true });
  }
});
