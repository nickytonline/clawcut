import { expect, it, vi, afterEach } from "vite-plus/test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { workspaceSkills } from "./sandbox/workspace-skills.mjs";
import { startSandbox } from "./openshell.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("refuses a remote OpenShell gateway", () => {
  vi.stubEnv("CLAWCUT_OPENSHELL_GATEWAY", "https://untrusted.invalid:1234");
  expect(() => startSandbox("openshell", {}, 8111)).toThrow("localhost");
});

// Exercise the real persistent stdio protocol without Docker or a model.
async function fixture(test, mode = "ok") {
  const dir = await mkdtemp(path.join(tmpdir(), "clawcut-cli-"));
  const log = path.join(dir, "commands");
  const cli = path.join(dir, "openshell");
  vi.stubEnv("OPENAI_API_KEY", "fake-key");
  await writeFile(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.OPENAI_API_KEY) process.exit(3);
const log = ${JSON.stringify(log)};
fs.appendFileSync(log, JSON.stringify(args)+"\\n");
const mode = ${JSON.stringify(mode)};
if (args.includes("exec")) {
  const send = data => console.log(JSON.stringify(data));
  send({denied:mode==="missing"?"ENOENT":"EACCES"});
  let turn,secret;
  require("node:readline").createInterface({input:process.stdin}).on("line", line=>{
    const msg=JSON.parse(line);
    if(msg.config){
      if(mode==="missing") fs.appendFileSync(log, "leaked");
      if(mode==="skills" && (msg.skills.length!==1 || msg.skills[0].name!=="pacing" || msg.skills[0].automatic!==false)) process.exit(4);
      secret=msg.config.test;
      send({ready:true});
    } else if(msg.skills) {
      if(msg.skills.length===0) secret="cleared";
    } else if(msg.turn) {
      if(mode==="hang") return;
      turn=msg.turn;
      send({
        turn:mode==="late"?"stale":turn,
        id:crypto.randomUUID(),auth:"Bearer "+crypto.randomUUID(),
        path:mode==="bad"?"https://untrusted.invalid/":"/mcp",body:"{}"
      });
    } else send({turn,content:secret+msg.body});
  });
}
`,
    { mode: 0o755 },
  );
  const sandbox = startSandbox(cli, { test: "only over stdin" }, 18_291);
  try {
    await test(sandbox);
  } finally {
    await sandbox.close();
    await sandbox.close();
    const logText = await readFile(log, "utf8");
    await rm(dir, { recursive: true, force: true });
    expect(logText).not.toContain("only over stdin");
    expect(logText).not.toContain("leaked");
    const commands = logText
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    expect(commands).toHaveLength(3);
    const [create, exec, cleanup] = commands;
    const name = create[create.indexOf("--name") + 1];
    expect(name).toMatch(/^clawcut-[a-f0-9]{11}$/);
    expect(create).toContain("--no-auto-providers");
    expect(create).toContain("--policy");
    expect(create).not.toContain("--upload");
    expect(exec).toContain(name);
    expect(exec).toContain("/usr/local/lib/clawcut-bridge.mjs");
    expect(cleanup.slice(-2)).toEqual(["delete", name]);
  }
}

it("keeps the same sandbox and routes each turn only to its temporary listener", async () => {
  const fetch = vi.fn(async () => new Response("!"));
  vi.stubGlobal("fetch", fetch);
  await fixture(async (sandbox) => {
    await sandbox.ready;
    for (const port of [8111, 8112]) {
      expect(await sandbox.run(port, new AbortController().signal)).toBe("only over stdin!");
      expect(fetch).toHaveBeenLastCalledWith(
        "http://127.0.0.1:" + port + "/mcp",
        expect.objectContaining({ method: "POST", redirect: "error" }),
      );
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
it.each(["missing", "bad", "late"])("fails closed on %s probe or packet", async (mode) => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await fixture(async (sandbox) => {
    if (mode === "missing") {
      await expect(sandbox.ready).rejects.toThrow("isolation");
    } else {
      await sandbox.ready;
      await expect(sandbox.run(8111, new AbortController().signal)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  }, mode);
});
it("rejects concurrent turns and tears down on cancellation", async () => {
  await fixture(async (sandbox) => {
    await sandbox.ready;
    const controller = new AbortController();
    const first = sandbox.run(8111, controller.signal);
    await expect(sandbox.run(8112, controller.signal)).rejects.toThrow("Wait");
    controller.abort();
    await expect(first).rejects.toThrow("cancelled");
    expect(sandbox.signal.aborted).toBe(true);
  }, "hang");
});

const pacing = {
  name: "pacing",
  description: "Check timing",
  instructions: "Review clip durations",
  approved: true,
  automatic: true,
  manualOnly: false,
};

it("sends approved skills after isolation and updates a warm workspace before the next turn", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("!")),
  );
  await fixture(async (sandbox) => {
    sandbox.setSkills([
      { ...pacing, manualOnly: true },
      { ...pacing, name: "unapproved", approved: false },
      { ...pacing, name: "built-in", builtIn: true },
    ]);
    await sandbox.ready;
    sandbox.setSkills([]);
    expect(await sandbox.run(8111, new AbortController().signal)).toBe("cleared!");
  }, "skills");
});

it("restores a bundled skill when the project override is removed", async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), "clawcut-skills-"));
  try {
    const root = path.join(workspace, "skills");
    await mkdir(path.join(root, "builtin"), { recursive: true });
    const existing = path.join(root, "builtin", "SKILL.md");
    await writeFile(existing, "bundled");
    const update = await workspaceSkills(workspace);
    await update([pacing, { ...pacing, name: "builtin" }]);
    expect(await readFile(existing, "utf8")).toContain(pacing.instructions);
    const file = path.join(root, "pacing", "SKILL.md");
    expect(await readFile(file, "utf8")).toContain("disable-model-invocation: false");
    await update([{ ...pacing, automatic: false, description: "test\ninstall: no" }]);
    expect(await readFile(file, "utf8")).toContain("disable-model-invocation: true");
    expect(await readFile(file, "utf8")).not.toContain("\ninstall:");
    await expect(update([{ ...pacing, name: "../escape" }])).rejects.toThrow(/Invalid/);
    await update([]);
    expect(await readdir(root)).toEqual(["builtin"]);
    expect(await readFile(existing, "utf8")).toBe("bundled");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
