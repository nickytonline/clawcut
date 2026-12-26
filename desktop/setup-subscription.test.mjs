import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("node:child_process", () => ({ execFile: vi.fn(), execFileSync: vi.fn() }));
const folder = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-copilot-")));
// An account parent can be an alias, as with /tmp on macOS.
const accounts = path.join(folder, "accounts");
await fs.mkdir(accounts);
await fs.symlink(accounts, path.join(folder, ".clawcut"), "junction");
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

it.each([chatgpt, copilot])("reads $name setup results through a linked parent", async (plan) => {
  const resolvedHome = path.join(accounts, plan.key);
  await fs.mkdir(resolvedHome);
  try {
    for (const result of ["connected", "failed", "certificate"]) {
      await fs.writeFile(plan.setupResult, result);
      expect(await plan.setupStatus(root, 0)).toBe(result);
      expect(await plan.setupStatus(root, Date.now() + 5000)).toBe("waiting");
      expect(await plan.setupStatus(accounts, 0)).toBe("waiting");
      expect(await plan.setupStatus(plan.home, 0)).toBe("waiting");
      expect(await plan.setupStatus(path.join(resolvedHome, "project"), 0)).toBe("waiting");
    }
  } finally {
    await fs.rm(resolvedHome, { recursive: true, force: true });
  }
});

it("refuses to read or remove a redirected provider directory", async () => {
  const other = path.join(folder, "other");
  await fs.mkdir(other);
  await fs.symlink(other, copilot.home, "junction");
  try {
    await fs.writeFile(copilot.setupResult, "connected");
    expect(await copilot.setupStatus(root, 0)).toBe("waiting");
    expect(await copilot.profileStatus(root)).toBe("none");
    await expect(copilot.signOut(root)).rejects.toThrow("could not remove");
    expect(await fs.readFile(copilot.setupResult, "utf8")).toBe("connected");
  } finally {
    await fs.unlink(copilot.home);
  }
});

it.skipIf(process.platform === "win32")(
  "ignores a linked setup result outside the account",
  async () => {
    await fs.mkdir(copilot.home);
    const target = path.join(folder, "other-result");
    await fs.writeFile(target, "connected");
    await fs.symlink(target, copilot.setupResult);
    expect(await copilot.setupStatus(root, 0)).toBe("waiting");
    await copilot.signOut(root);
    expect(await fs.readFile(target, "utf8")).toBe("connected");
  },
);

it.each([
  { initial: "missing", known: false },
  { initial: "rejected", known: true },
])(
  "uses device login for a $initial Copilot sign-in and removes only Copilot on sign-out",
  async ({ known }) => {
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
    const verifyProfile = vi.fn().mockResolvedValueOnce(known).mockResolvedValueOnce(true);
    const command = vi.fn(async () => ({
      models: [{ key: "github-copilot/" + model, available: true }],
    }));
    if (known) {
      command.mockResolvedValueOnce({
        models: [],
        providerOutcomes: [{ provider: copilot.provider, status: "auth-rejected" }],
      });
    }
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
    expect(command).toHaveBeenCalledTimes(known ? 2 : 1);
    expect(command).toHaveBeenLastCalledWith([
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
  },
);

it.each([chatgpt, copilot])(
  "does not prompt for another $name login just because discovery returns no models",
  async (plan) => {
    vi.spyOn(fs, "stat").mockResolvedValueOnce({});
    const command = vi.fn(async () => ({ models: [] }));
    await expect(
      setupSubscription({ ...plan, verifyProfile: async () => true, command }),
    ).rejects.toThrow("No eligible " + plan.name + " models");
    expect(execFileSync).not.toHaveBeenCalled();
    expect(command).toHaveBeenCalledOnce();
    expect(await plan.setupStatus(root, 0)).toBe("failed");
    await plan.signOut(root);
  },
);

it.each([
  { plan: chatgpt, type: "oauth", id: "gpt-5.5" },
  { plan: copilot, type: "token", id: model },
])(
  "checks the local $plan.name profile independently of model discovery",
  async ({ plan, type, id }) => {
    const realpath = fs.realpath;
    vi.spyOn(fs, "realpath").mockImplementation((file) =>
      file === cli ? Promise.resolve(cli) : realpath(file),
    );
    vi.spyOn(fs, "stat").mockResolvedValueOnce({});
    await fs.mkdir(plan.env.OPENCLAW_STATE_DIR, { recursive: true });
    await fs.writeFile(plan.inventory, JSON.stringify([id]));
    // A model list is not a completion signal from the Terminal process.
    expect(await plan.setupStatus(root, 0)).toBe("waiting");
    const profile = { provider: plan.provider, id: plan.profile, type };
    const auth = vi.fn().mockReturnValue([profile]);
    execFile.mockImplementation((_node, _args, _options, done) => {
      done(null, JSON.stringify({ profiles: auth() }));
      return {
        stdin: { on: vi.fn(), end: vi.fn() },
        once: (_event, close) => queueMicrotask(close),
      };
    });
    await expect(
      setupSubscription({
        ...plan,
        command: async () => {
          throw Error("private provider detail");
        },
      }),
    ).rejects.toThrow("private provider detail");
    expect(await plan.models(root)).toEqual([]);
    expect(await fs.readFile(plan.setupResult, "utf8")).toBe("failed");
    expect(await plan.setupStatus(root, 0)).toBe("failed");
    expect(await plan.profileStatus(root)).toBe("saved");
    expect(execFile.mock.lastCall[1]).toEqual([
      cli,
      "models",
      "auth",
      "list",
      "--provider",
      plan.provider,
      "--json",
    ]);
    expect(execFileSync).not.toHaveBeenCalled();

    // A stale catalog also cannot establish a saved sign-in.
    await fs.writeFile(plan.inventory, JSON.stringify([id]));
    auth.mockReturnValueOnce([]);
    expect(await plan.profileStatus(root)).toBe("none");
    auth.mockReturnValueOnce(null);
    expect(await plan.profileStatus(root)).toBe("unknown");
    execFile.mockClear();
    expect(await plan.profileStatus(plan.home)).toBe("none");
    await plan.signOut(root);
    expect(await plan.profileStatus(root)).toBe("none");
    expect(execFile).not.toHaveBeenCalled();
  },
);
