import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { networkGrants } from "./network-grants.mjs";
import { projectNetwork } from "./project-network.mjs";
import { projectWeb } from "./web.mjs";

const original = "https://example.com/org/photo.png?token=private";
const picture = { type: "image/png", data: "YQ==" };
const scoped = { host: "example.com", includeSubdomains: false, pathPrefix: "/org" };

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "clawcut-grants-")));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, ".clawcut"));
  const user = path.join(root, "user");
  const read = () => projectNetwork(root, user);
  const guest = vi.fn().mockResolvedValue(picture);
  const agent = {
    status: () => "ready",
    setNetwork: vi.fn(),
    withOnce: vi.fn((_domains, _grants, _once, fetch) => fetch()),
    web: guest,
  };
  const session = { root, network: await read(), agent };
  const access = networkGrants(session);
  t.onTestFinished(() => access.close());
  const web = projectWeb(
    () => session,
    () => user,
  );
  const controller = new AbortController();
  const run = (url = original, turn = { agent: true }, signal = controller.signal) =>
    web(
      session,
      { name: "import_web_asset", arguments: { url } },
      signal,
      { record: vi.fn() },
      turn,
    );
  async function prompt() {
    await vi.waitFor(() => expect(access.prompt).toBeDefined());
    return access.prompt;
  }
  const decide = (choice, wholeHost = false, token = access.prompt?.token) =>
    access.decide({ id: "demo", token, choice, wholeHost });
  return { access, run, root, agent, guest, prompt, decide, read, controller };
}

it("spends a one-shot grant before asking about the redirect, even within one host", async (t) => {
  const { run, guest, prompt, decide, agent, root } = await fixture(t);
  guest
    .mockResolvedValueOnce({ location: "?token=other" })
    .mockResolvedValueOnce({ location: "https://cdn.example.com/more.png" });
  const result = run();
  const first = await prompt();
  expect(first).toMatchObject({ method: "GET", url: original, pathPrefix: "/org" });
  await decide("once");
  expect((await prompt()).url).toBe("https://example.com/org/photo.png?token=other");
  await expect(decide("project", true, first.token)).rejects.toThrow("expired");
  expect(guest).toHaveBeenCalledOnce();
  await decide("once");
  expect((await prompt()).url).toBe("https://cdn.example.com/more.png");
  await decide("once");
  await expect(result).resolves.toMatchObject({ name: "more.png" });
  expect(agent.withOnce).toHaveBeenCalledTimes(3);
  expect(agent.setNetwork).not.toHaveBeenCalled();
  expect(await fs.readdir(path.join(root, ".clawcut"))).toEqual([]);
});

it("keeps session access separate from MCP, project storage and later projects", async (t) => {
  const { access, run, guest, prompt, decide, agent, root, read } = await fixture(t);
  const first = run();
  await prompt();
  await decide("session");
  await first;
  expect(access.rules).toEqual([scoped]);
  expect(agent.setNetwork).toHaveBeenCalledWith([], [scoped]);
  await run("https://example.com/org/second.png");
  await expect(run(original, null)).rejects.toThrow("Agent Settings");
  expect(guest).toHaveBeenCalledTimes(2);

  const other = run("https://example.com/other/pic.png");
  await prompt();
  await decide("project");
  await other;
  const saved = [{ ...scoped, pathPrefix: "/other" }];
  expect(agent.setNetwork).toHaveBeenLastCalledWith(saved, [scoped]);
  expect(await read()).toEqual({ domains: saved, approved: true });
  const text = await fs.readFile(path.join(root, ".clawcut/network.json"), "utf8");
  expect(text).not.toContain("/org");

  const second = run("https://assets.example.org/pic.png");
  await prompt();
  await decide("session", true);
  await second;
  const apply = vi.fn();
  await access.revoke(scoped, apply);
  expect(apply).toHaveBeenCalledWith([{ host: "assets.example.org", includeSubdomains: false }]);
  await access.revoke(undefined, apply);
  expect(apply).toHaveBeenLastCalledWith([]);
  expect(access.rules).toEqual([]);
  const third = run();
  await prompt();
  await decide("session");
  await third;
  access.close();
  expect(access.rules).toEqual([]);
  await expect(run()).rejects.toThrow("expired");
});

it("rejects stale decisions and an externally changed list after review", async (t) => {
  const { run, guest, prompt, decide, root, agent } = await fixture(t);
  const result = expect(run()).rejects.toThrow("Review changed");
  await prompt();
  await fs.writeFile(path.join(root, ".clawcut/network.json"), "{}");
  await expect(decide("project")).rejects.toThrow("Review changed");
  await result;
  expect(guest).not.toHaveBeenCalled();
  expect(agent.setNetwork).not.toHaveBeenCalled();
});

it("ties a HEAD check to the root and drops a cancelled prompt without installing anything", async (t) => {
  const { run, guest, prompt, decide, agent, controller, access } = await fixture(t);
  const head = vi.fn().mockResolvedValue(204);
  const check = run("https://example.com/", { agent: true, method: "HEAD", fetch: head });
  expect(await prompt()).toMatchObject({ method: "HEAD", url: "https://example.com/" });
  await expect(decide("session", false)).rejects.toThrow("expired");
  await decide("once");
  expect(await check).toBe(204);
  expect(head).toHaveBeenCalledOnce();
  const cancelled = expect(run()).rejects.toThrow();
  const { token } = await prompt();
  controller.abort();
  await cancelled;
  expect(access.prompt).toBeUndefined();
  await expect(decide("session", true, token)).rejects.toThrow("expired");
  expect(guest).not.toHaveBeenCalled();
  expect(agent.setNetwork).not.toHaveBeenCalled();
});

it("rejects late completion after close and never activates failed session updates", async (t) => {
  const { access, run, guest, prompt, decide, agent } = await fixture(t);
  agent.setNetwork.mockRejectedValueOnce(Error("policy failed"));
  const failed = expect(run()).rejects.toThrow("Could not finish this web request.");
  await prompt();
  await expect(decide("session")).rejects.toThrow("policy failed");
  await failed;
  expect(access.rules).toEqual([]);
  const wait = Promise.withResolvers();
  agent.setNetwork.mockImplementationOnce(() => wait.promise);
  const next = expect(run()).rejects.toThrow("Project closed");
  await prompt();
  const pending = expect(decide("session")).rejects.toThrow("Project closed");
  await vi.waitFor(() => expect(agent.setNetwork).toHaveBeenCalledTimes(2));
  access.close();
  wait.resolve();
  await Promise.all([next, pending]);
  expect(guest).not.toHaveBeenCalled();
  expect(access.rules).toEqual([]);
});

it("drops revoked permissions even when OpenShell fails to confirm and must close", async (t) => {
  const { access, run, prompt, decide } = await fixture(t);
  const first = run();
  await prompt();
  await decide("session");
  await first;
  await expect(
    access.revoke(undefined, async () => {
      expect(access.rules).toEqual([]);
      throw Error("gateway unavailable");
    }),
  ).rejects.toThrow("gateway unavailable");
  expect(access.rules).toEqual([]);
});

it("expires unanswered reviews and refuses late decisions", async (t) => {
  const { access, decide, guest } = await fixture(t);
  vi.useFakeTimers();
  try {
    const approval = access.request(new URL(original), "GET", {
      signal: new AbortController().signal,
      fetch: guest,
    });
    const { token } = access.prompt;
    const expired = expect(approval).rejects.toThrow("expired");
    await vi.advanceTimersByTimeAsync(120_000);
    await expired;
    await expect(decide("once", false, token)).rejects.toThrow("expired");
    expect(guest).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("applies a committed project grant on cancellation without running the cancelled fetch", async (t) => {
  const { run, guest, prompt, decide, agent, read, controller } = await fixture(t);
  const cancelled = expect(run()).rejects.toThrow();
  await prompt();
  const rename = fs.rename;
  const saving = vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
    await rename(...args);
    controller.abort();
  });
  t.onTestFinished(() => saving.mockRestore());
  await decide("project");
  await cancelled;
  expect(await read()).toEqual({ domains: [scoped], approved: true });
  expect(agent.setNetwork).toHaveBeenCalledWith([scoped], []);
  expect(guest).not.toHaveBeenCalled();
  await run(original, { agent: true }, new AbortController().signal);
  expect(guest).toHaveBeenCalledOnce();
});

it("restores local approval when the project settings file cannot be replaced", async (t) => {
  const { run, guest, prompt, decide, read, root } = await fixture(t);
  const rename = fs.rename;
  async function failedSave() {
    const failure = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === path.join(root, ".clawcut", "network.json")) {
        throw Error("read only");
      }
      await rename(from, to);
    });
    try {
      const result = expect(run("https://example.com/new/photo.png")).rejects.toThrow(
        "Could not save",
      );
      await prompt();
      await expect(decide("project")).rejects.toThrow("Could not save");
      await result;
    } finally {
      failure.mockRestore();
    }
  }
  await failedSave();
  expect(await fs.readdir(path.join(root, "user", "project-permissions"))).toEqual([]);
  const first = run();
  await prompt();
  await decide("project");
  await first;
  await failedSave();
  expect(await read()).toEqual({ domains: [scoped], approved: true });
  await run();
  expect(guest).toHaveBeenCalledTimes(2);
});

it("offers only explicit whole-host session access for unsupported benign encodings", async (t) => {
  const { run, prompt, decide, access, agent, read } = await fixture(t);
  await expect(run("https://example.com/org%2Ffile.png")).rejects.toThrow("encoded separators");
  const url = "https://example.com/caf%c3%a9/Photo_%28cropped%29.png";
  const result = run(url);
  expect(await prompt()).toMatchObject({ url, sessionHostOnly: true });
  await expect(decide("once", true)).rejects.toThrow("expired");
  await expect(decide("project", true)).rejects.toThrow("expired");
  await expect(decide("session")).rejects.toThrow("expired");
  await decide("session", true);
  await result;
  expect(agent.withOnce).not.toHaveBeenCalled();
  expect(access.rules).toEqual([{ host: "example.com", includeSubdomains: false }]);
  expect(await read()).toEqual({ domains: [], approved: true });
});

it("reports that the grant was saved if the live update fails and never fetches", async (t) => {
  const { run, guest, prompt, decide, agent, read } = await fixture(t);
  agent.setNetwork.mockRejectedValueOnce(Error("policy failure"));
  const failed = expect(run()).rejects.toThrow("Project permission saved");
  await prompt();
  await expect(decide("project")).rejects.toThrow("Project permission saved");
  await failed;
  expect(await read()).toEqual({ domains: [scoped], approved: true });
  expect(guest).not.toHaveBeenCalled();
});
