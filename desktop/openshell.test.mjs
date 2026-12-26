import { expect, it, vi, afterEach } from "vite-plus/test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import path from "node:path";
import { workspaceSkills } from "./sandbox/workspace-skills.mjs";
import { startSandbox } from "./openshell.mjs";
import { sandboxLifecycle } from "./sandbox-lifecycle.mjs";
import { createActor, fromCallback, fromPromise, SimulatedClock, toPromise } from "xstate";

// Execute the test CLI with Node directly. Windows cannot launch a shebang
// script via execFile or spawn. Keep the actual child processes and stdio.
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
  const cli = path.join(dir, "openshell.cjs");
  vi.stubEnv("OPENAI_API_KEY", "fake-key");
  await writeFile(
    cli,
    `const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.OPENAI_API_KEY) process.exit(3);
const log = ${JSON.stringify(log)};
fs.appendFileSync(log, JSON.stringify(args)+"\\n");
const mode = ${JSON.stringify(mode)};
if (args.includes("create") && mode==="create-fails") process.exit(2);
if (args.includes("create") && mode==="creating") setInterval(()=>{},1000);
if (args.includes("update") && mode==="cleanup-fails") process.exit(2);

const file = log + ".network";
const network = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
if (args.includes("--policy")) {
  const text = fs.readFileSync(args[args.indexOf("--policy") + 1], "utf8");
  const current = JSON.parse(text.split("network_policies: ")[1]);
  for (const [name, rule] of Object.entries(current)) rule.name = name;
  fs.writeFileSync(file, JSON.stringify(current));
}
if (args.includes("update") && mode !== "stale") {
  delete network.one_shot;
  fs.writeFileSync(file, JSON.stringify(network));
}
if (args.includes("policy") && args.includes("get")) {
  const policy = {network_policies:mode === "mismatch" ? {external:{}} : network};
  console.log(JSON.stringify({status:"effective",policy_source:"sandbox",scope:"sandbox",policy}));
}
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
      send({ready:mode!=="bad-ready"});
      if(mode==="unsolicited") send({turn:crypto.randomUUID(),content:"unexpected"});
    } else if(msg.skills) {
      if(msg.skills.length===0) secret="cleared";
    } else if(msg.turn) {
      if(mode==="hang") return;
      if(mode==="recover" && !turn) {
        turn=msg.turn;
        send({turn,failed:true});
        return;
      }
      turn=msg.turn;
      send({
        turn:mode==="late"?"stale":turn,
        id:crypto.randomUUID(),auth:"Bearer "+crypto.randomUUID(),
        path:mode==="bad"?"https://untrusted.invalid/":"/mcp",body:"{}"
      });
    } else if(mode==="http-error") send({turn,content:msg.status+" "+msg.body});
    else send({turn,content:secret+msg.body});
  });
}
`,
    { mode: 0o755 },
  );
  const sandbox = startSandbox(cli, { test: "only over stdin" }, 18_291);
  try {
    await test(sandbox, log);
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
    const early = mode === "creating" || mode === "create-fails";
    expect(commands.filter((args, i) => i < 2 || !args.includes("policy"))).toHaveLength(
      early ? 2 : mode === "mismatch" ? 3 : 4,
    );
    const [create, inspect, exec] = commands;
    const cleanup = commands.at(-1);
    const name = create[create.indexOf("--name") + 1];
    expect(name).toMatch(/^clawcut-[a-f0-9]{11}$/);
    expect(create).toContain("--no-auto-providers");
    expect(create).toContain("--policy");
    expect(create).not.toContain("--upload");
    if (!early) {
      expect(inspect.slice(-6)).toEqual(["policy", "get", name, "--full", "-o", "json"]);
    }
    if (!early && mode !== "mismatch") {
      expect(exec).toContain(name);
      expect(exec).toContain("/usr/local/lib/clawcut-bridge.mjs");
    }
    expect(cleanup.slice(-2)).toEqual(["delete", name]);
  }
}

it.each(["success", "abort", "timeout", "cleanup-fails", "stale"])(
  "waits for one-shot policy install and revocation on %s",
  async (mode) => {
    await fixture(async (sandbox, log) => {
      await sandbox.ready;
      const once = {
        url: "https://example.com/photo?secret",
        method: "GET",
        token: crypto.randomUUID(),
      };
      const commands = async () =>
        (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map((row) => JSON.parse(row));
      const run = sandbox.withOnce([], [], once, async () => {
        const calls = await commands();
        expect(calls.at(-1)).toContain("get");
        expect(calls.at(-2)).toContain("set");
        expect(calls.at(-2)).toContain("--wait");
        if (mode === "abort") {
          AbortSignal.abort().throwIfAborted();
        } else if (mode === "timeout") {
          throw Error("timed out");
        }
        return "complete";
      });
      if (mode === "success") {
        await expect(run).resolves.toBe("complete");
      } else {
        await expect(run).rejects.toThrow(/abort|timed out|sandbox was closed/i);
      }
      const calls = await commands();
      const remove = calls.find((args) => args.includes("update"));
      expect(remove).toEqual(expect.arrayContaining(["--remove-rule", "one_shot", "--wait"]));
      expect(JSON.stringify(calls)).not.toContain("secret");
      expect(sandbox.signal.aborted).toBe(mode === "cleanup-fails" || mode === "stale");
    }, mode);
  },
);

it("tears down a sandbox with unexpected network grants before starting the bridge", async () => {
  await fixture(async (sandbox) => {
    await expect(sandbox.ready).rejects.toThrow("Could not create");
  }, "mismatch");
});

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
it("relays the original HTTP failure status and body to the sandbox", async () => {
  vi.stubGlobal("fetch", async () => new Response("Busy", { status: 503 }));
  await fixture(async (sandbox) => {
    await sandbox.ready;
    expect(await sandbox.run(8111, new AbortController().signal)).toBe("503 Busy");
  }, "http-error");
});

it.each(["missing", "bad-ready", "bad", "late"])(
  "fails closed on %s probe or packet",
  async (mode) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await fixture(async (sandbox) => {
      if (mode === "missing" || mode === "bad-ready") {
        await expect(sandbox.ready).rejects.toThrow("isolation");
      } else {
        await sandbox.ready;
        await expect(sandbox.run(8111, new AbortController().signal)).rejects.toThrow();
      }
      expect(fetch).not.toHaveBeenCalled();
    }, mode);
  },
);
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

it("closes on an unsolicited packet while idle without waiting for another turn", async () => {
  await fixture(async (sandbox) => {
    await sandbox.ready;
    await vi.waitFor(() => expect(sandbox.signal.aborted).toBe(true));
    await expect(sandbox.run(8111, new AbortController().signal)).rejects.toThrow("isolation");
  }, "unsolicited");
});

it("leaves a warm sandbox ready when a turn was cancelled before it started", async () => {
  const fetch = vi.fn(async () => new Response("!"));
  vi.stubGlobal("fetch", fetch);
  await fixture(async (sandbox) => {
    await sandbox.ready;
    await expect(sandbox.run(8111, AbortSignal.abort(Error("withdrawn")))).rejects.toThrow(
      "withdrawn",
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(await sandbox.run(8112, new AbortController().signal)).toBe("only over stdin!");
    expect(fetch).toHaveBeenCalledOnce();
  });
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

it("rejects early turns and cleans up exactly once when closed during creation", async () => {
  await fixture(async (sandbox, log) => {
    await expect(sandbox.run(8111, new AbortController().signal)).rejects.toThrow("startup");
    await vi.waitFor(async () => {
      expect(await readFile(log, "utf8")).toContain('"create"');
    });
    const rejected = expect(sandbox.ready).rejects.toThrow("Project closed");
    await Promise.all([sandbox.close(), sandbox.close(), rejected]);
    await expect(sandbox.run(8111, new AbortController().signal)).rejects.toThrow("Project closed");
  }, "creating");
});

it("attempts cleanup after creation fails without launching the bridge", async () => {
  await fixture(async (sandbox) => {
    await expect(sandbox.ready).rejects.toThrow("Could not create");
    expect(sandbox.signal.aborted).toBe(true);
  }, "create-fails");
});

it("times out startup without accepting a late creation", async () => {
  const clock = new SimulatedClock();
  const creation = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const controller = new AbortController();
  const bridge = vi.fn();
  const cleanup = vi.fn(async () => {});
  const machine = sandboxLifecycle.provide({
    actors: {
      create: fromPromise(() => creation.promise),
      bridge: fromCallback(bridge),
      cleanup: fromPromise(cleanup),
    },
  });
  const actor = createActor(machine, { clock, input: { ready, controller } }).start();
  const closed = toPromise(actor);
  clock.increment(299_999);
  expect(controller.signal.aborted).toBe(false);
  clock.increment(1);
  await expect(ready.promise).rejects.toThrow("startup timed out");
  creation.resolve();
  await closed;
  expect(controller.signal.aborted).toBe(true);
  expect(bridge).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
});

it("recovers after a failed turn and detaches the old cancellation listener", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("!")),
  );
  await fixture(async (sandbox) => {
    await sandbox.ready;
    const old = new AbortController();
    await expect(sandbox.run(8111, old.signal)).rejects.toThrow("request failed");
    const next = sandbox.run(8112, new AbortController().signal);
    old.abort();
    expect(await next).toBe("only over stdin!");
    expect(sandbox.signal.aborted).toBe(false);
  }, "recover");
});

it("times out a stalled turn and refuses further turns", async () => {
  await fixture(async (sandbox) => {
    await sandbox.ready;
    const signal = new AbortController().signal;
    await expect(sandbox.run(8111, signal, 10)).rejects.toThrow("request timed out");
    expect(sandbox.signal.aborted).toBe(true);
    await expect(sandbox.run(8112, signal)).rejects.toThrow("request timed out");
  }, "hang");
});

it("aborts forwarding on close and ignores the late response", async () => {
  const forwarding = Promise.withResolvers();
  const response = Promise.withResolvers();
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, options) => {
      forwarding.resolve(options.signal);
      return response.promise;
    }),
  );
  await fixture(async (sandbox) => {
    await sandbox.ready;
    const result = sandbox.run(8111, new AbortController().signal);
    const signal = await forwarding.promise;
    const rejected = expect(result).rejects.toThrow("Project closed");
    await Promise.all([sandbox.close(), rejected]);
    expect(signal.aborted).toBe(true);
    response.resolve(new Response("late"));
  });
});
