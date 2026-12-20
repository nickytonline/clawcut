import { expect, it, vi, afterEach } from "vite-plus/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { exchange, runSandbox } from "./openshell.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const line = (message) => JSON.stringify(message) + "\n";

it.each([{ denied: "ENOENT" }, { denied: "allowed" }, { stdout: "unconfined" }])(
  "withholds credentials on a failed probe %j",
  async (probe) => {
    const output = new PassThrough();
    await expect(
      exchange(Readable.from([line(probe)]), output, { secret: "private" }, 8111),
    ).rejects.toThrow();
    expect(output.read()).toBeNull();
  },
);

it("passes only authenticated broker requests to the fixed desktop listener", async () => {
  const fetch = vi.fn(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const request = { id: randomUUID(), path: "/mcp", auth: "Bearer " + randomUUID(), body: "{}" };
  const output = new PassThrough();
  const input = Readable.from([
    line({ denied: "EACCES" }),
    line(request),
    line({ stdout: "finished" }),
  ]);
  expect(await exchange(input, output, {}, 8111)).toBe("finished");
  expect(fetch).toHaveBeenCalledWith(
    "http://127.0.0.1:8111/mcp",
    expect.objectContaining({ method: "POST", redirect: "error" }),
  );
  expect((await output.toArray()).join("")).toContain(request.id);
  const bad = Readable.from([
    line({ denied: "EPERM" }),
    line({ ...request, path: "https://untrusted.invalid/" }),
  ]);
  await expect(exchange(bad, new PassThrough(), {}, 8111)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
});

it("refuses a remote OpenShell gateway", async () => {
  vi.stubEnv("CLAWCUT_OPENSHELL_GATEWAY", "https://untrusted.invalid:1234");
  await expect(runSandbox("openshell", {}, 8111, new AbortController().signal)).rejects.toThrow(
    "localhost",
  );
});

it.each([true, false])(
  "runs the agent only inside a fresh sandbox and cleans up (probe passes: %s)",
  async (ok) => {
    const dir = await mkdtemp(path.join(tmpdir(), "clawcut-cli-"));
    try {
      const cli = path.join(dir, "openshell");
      const log = path.join(dir, "commands");
      vi.stubEnv("OPENAI_API_KEY", "fake-key");
      await writeFile(
        cli,
        `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.OPENAI_API_KEY) process.exit(3);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args)+"\\n");
if (args.includes("exec")) {
  console.log(JSON.stringify({denied:${JSON.stringify(ok ? "EACCES" : "ENOENT")}}));
  process.stdin.once("data", data => {
    console.log(JSON.stringify({stdout:JSON.parse(data).config.test}));
    process.stdin.pause();
  });
}
`,
        { mode: 0o755 },
      );
      const task = runSandbox(cli, { test: "only over stdin" }, 8111, new AbortController().signal);
      if (ok) {
        expect(await task).toBe("only over stdin");
      } else {
        await expect(task).rejects.toThrow("isolation");
      }
      const logText = await readFile(log, "utf8");
      expect(logText).not.toContain("only over stdin");
      const [create, execute, cleanup] = logText
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s));
      const name = create[create.indexOf("--name") + 1];
      expect(name).toMatch(/^clawcut-[a-f0-9]{11}$/);
      expect(create).toContain("--no-auto-providers");
      expect(create).toContain("--policy");
      expect(create).not.toContain("--upload");
      expect(execute).toContain(name);
      expect(execute).toContain("/usr/local/lib/clawcut-bridge.mjs");
      expect(cleanup.slice(-2)).toEqual(["delete", name]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
