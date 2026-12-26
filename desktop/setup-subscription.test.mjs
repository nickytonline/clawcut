import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("node:child_process", () => ({ execFile: vi.fn(), execFileSync: vi.fn() }));
const folder = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-copilot-")));
vi.stubEnv("HOME", folder);
vi.stubEnv("USERPROFILE", folder);
const { cli, subscriptions } = await import("./subscriptions.mjs");
const { setupSubscription } = await import("./setup-subscription.mjs");
const { copilot, chatgpt } = subscriptions;
const root = path.join(folder, "project");
const model = "claude-sonnet-5";

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(folder, { recursive: true, force: true });
});

it("uses device login in its own home, publishes verified models and removes only Copilot on sign-out", async () => {
  expect(copilot.home).toBe(path.join(folder, ".clawcut", "copilot"));
  await fs.mkdir(chatgpt.home, { recursive: true });
  await fs.writeFile(chatgpt.inventory, "[]");
  // A fresh test checkout needs neither the optional CLI nor a real terminal.
  const realpath = fs.realpath;
  vi.spyOn(fs, "realpath").mockImplementation((file) =>
    file === cli ? Promise.resolve(cli) : realpath(file),
  );
  vi.spyOn(fs, "stat").mockResolvedValueOnce({});
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { configurable: true, value: true });
  const verifyProfile = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const command = vi.fn(async () => ({
    models: [{ key: "github-copilot/" + model, available: true }],
  }));
  try {
    await setupSubscription({ ...copilot, verifyProfile, command });
  } finally {
    if (original) {
      Object.defineProperty(process.stdin, "isTTY", original);
    } else {
      Reflect.deleteProperty(process.stdin, "isTTY");
    }
  }
  expect(execFileSync).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    [cli, "models", "auth", "login-github-copilot", "--yes"],
    { cwd: copilot.home, env: copilot.env, stdio: "inherit" },
  );
  expect(verifyProfile).toHaveBeenCalledTimes(2);
  expect(command).toHaveBeenCalledExactlyOnceWith([
    "models",
    "list",
    "--all",
    "--refresh",
    "--provider",
    "github-copilot",
  ]);
  expect(JSON.parse(await fs.readFile(copilot.env.OPENCLAW_CONFIG_PATH, "utf8"))).toMatchObject({
    plugins: { allow: ["github-copilot"] },
    auth: { order: { "github-copilot": ["github-copilot:github"] } },
  });
  expect(await copilot.models(root)).toEqual([model]);
  expect(await copilot.models(copilot.home)).toEqual([]);
  expect(await copilot.setupStatus(root, 0)).toBe("connected");
  expect(await copilot.setupStatus(root, Date.now() + 5000)).toBe("waiting");
  await copilot.signOut(root);
  await expect(fs.stat(copilot.home)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(chatgpt.inventory, "utf8")).toBe("[]");
});

it("clears stale models and reports failed discovery without recording raw errors", async () => {
  vi.spyOn(fs, "stat").mockResolvedValueOnce({});
  await fs.mkdir(copilot.home, { recursive: true });
  await fs.writeFile(copilot.inventory, JSON.stringify([model]));
  await expect(
    setupSubscription({
      ...copilot,
      verifyProfile: async () => true,
      command: async () => {
        throw Error("private provider detail");
      },
    }),
  ).rejects.toThrow("private provider detail");
  expect(await fs.readFile(copilot.inventory, "utf8")).toBe("[]");
  expect(await fs.readFile(copilot.setupFailure, "utf8")).toBe("failed");
  expect(await copilot.setupStatus(root, 0)).toBe("failed");
  expect(execFileSync).not.toHaveBeenCalled();
});
