import { execFile } from "node:child_process";
import { expect, it, vi } from "vite-plus/test";
import { subscriptions } from "./subscriptions.mjs";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
const { copilot, chatgpt } = subscriptions;
const model = "claude-sonnet-5";
const profile = { provider: "github-copilot", id: "github-copilot:github", type: "token" };

it("only accepts the dedicated Copilot device profile", () => {
  expect(copilot.signedIn({ profiles: [profile] })).toBe(true);
  for (const profiles of [
    [],
    [profile, profile],
    [{ ...profile, provider: "openai" }],
    [{ ...profile, id: "github-copilot:other" }],
    [{ ...profile, type: "api_key" }],
  ]) {
    expect(copilot.signedIn({ profiles })).toBe(false);
  }
  expect(copilot.home).not.toBe(chatgpt.home);
  expect(copilot.env.OPENCLAW_STATE_DIR).not.toBe(chatgpt.env.OPENCLAW_STATE_DIR);
});

it("offers available Copilot models across families and ignores stale or invalid results", () => {
  const models = [
    { key: "github-copilot/" + model, available: true },
    { key: "github-copilot/gpt-5.5", available: true },
    { key: "github-copilot/gpt-5.5", available: true },
    { key: "github-copilot/hidden", available: false },
    { key: "github-copilot/unverified" },
    { key: "openai/other", available: true },
    { key: "github-copilot/../other", available: true },
    { key: "github-copilot/text-embedding-3", available: true },
  ];
  expect(copilot.catalog({ models })).toEqual([model, "gpt-5.5"]);
  expect(
    copilot.catalog({
      models,
      providerOutcomes: [{ provider: profile.provider, status: "auth-rejected" }],
    }),
  ).toEqual([]);
});

it("sends only text on stdin, checks the response route and never inherits tokens", async () => {
  const reply = {
    ok: true,
    capability: "model.run",
    transport: "local",
    provider: profile.provider,
    model,
    outputs: [{ text: "answer" }],
  };
  const stdin = { on: vi.fn(), end: vi.fn() };
  execFile.mockImplementationOnce((node, args, options, done) => {
    done(null, JSON.stringify(reply));
    return { stdin, once: vi.fn() };
  });
  const signal = new AbortController().signal;
  expect(await copilot.infer(model, "instructions", "private text", signal)).toBe("answer");
  const [, args, options] = execFile.mock.calls[0];
  expect(args.slice(1)).toEqual([
    "infer",
    "model",
    "run",
    "--local",
    "--model",
    "github-copilot/" + model,
    "--prompt-stdin",
    "--json",
  ]);
  expect(options.cwd).toBe(copilot.home);
  expect(options.signal).toBe(signal);
  for (const key of ["OPENAI_API_KEY", "GITHUB_TOKEN", "GH_TOKEN", "COPILOT_GITHUB_TOKEN"]) {
    expect(options.env).not.toHaveProperty(key);
  }
  expect(stdin.end).toHaveBeenCalledWith("instructions\n\nprivate text");
  expect(() => copilot.output({ ...reply, provider: "openai" }, model)).toThrow();
  expect(() => copilot.output({ ...reply, model: "other" }, model)).toThrow();
  await expect(copilot.infer("openai/gpt-5.5", "", "")).rejects.toThrow();
  expect(execFile).toHaveBeenCalledOnce();
});
