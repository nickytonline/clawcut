import { afterAll, beforeEach, expect, it, vi } from "vite-plus/test";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Use a temporary home and a stand-in CLI. The real account folder is never touched.
const folder = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-sign-out-")));
vi.stubEnv("HOME", folder);
vi.stubEnv("USERPROFILE", folder);
vi.stubEnv("PATH", folder + path.delimiter + process.env.PATH);
const { subscriptions } = await import("./subscriptions.mjs");
const { command, home, signOut: signOutChatGPT } = subscriptions.chatgpt;
const saved = path.join(home, "state", "openclaw.sqlite");
const project = path.join(folder, "project");

beforeEach(async () => {
  await fs.rm(home, { recursive: true, force: true });
  await fs.mkdir(path.dirname(saved), { recursive: true });
  await fs.writeFile(saved, "fake sign-in");
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await fs.rm(folder, { recursive: true, force: true });
});
const exists = (file) =>
  fs.lstat(file).then(
    () => true,
    () => false,
  );

it("uses the temporary home", () => {
  expect(home).toBe(path.join(folder, ".clawcut", "chatgpt"));
});

it("removes every saved account file and can be repeated", async () => {
  await fs.writeFile(path.join(home, "openclaw.json.bak"), "backup");
  await signOutChatGPT(project);
  expect(await exists(home)).toBe(false);
  await expect(signOutChatGPT(project)).resolves.toBeUndefined();
});

it.skipIf(process.platform === "win32")(
  "waits for a running CLI that keeps writing, and refuses new ones meanwhile",
  async () => {
    // Ignores the first stop signal and rewrites the sign-in until it is killed.
    await fs.writeFile(
      path.join(folder, "node"),
      `#!/bin/sh\ntrap '' TERM\necho started > "${folder}/started"\nwhile :; do mkdir -p "${path.dirname(saved)}"; echo again > "${saved}"; sleep 0.05; done\n`,
      { mode: 0o755 },
    );
    const request = command(["infer"]).catch((/** @type {unknown} */ error) => error);
    await vi.waitFor(
      async () => expect(await exists(path.join(folder, "started"))).toBe(true),
      5000,
    );
    const signOut = signOutChatGPT(project);
    await expect(command(["infer"])).rejects.toThrow("signed out");
    await signOut;
    expect(await request).toBeInstanceOf(Error);
    await delay(300);
    expect(await exists(home)).toBe(false);
  },
  15_000,
);

it.skipIf(process.platform === "win32")(
  "never follows a link out of the account folder",
  async () => {
    const other = path.join(folder, "other");
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, "keep"), "keep");
    await fs.rm(home, { recursive: true });
    await fs.symlink(other, home);
    await expect(signOutChatGPT(project)).rejects.toThrow("could not remove");
    expect(await exists(path.join(other, "keep"))).toBe(true);
  },
);

it("keeps a project saved inside the account folder", async () => {
  await expect(signOutChatGPT(path.join(home, "project"))).rejects.toThrow("could not remove");
  expect(await exists(saved)).toBe(true);
});
