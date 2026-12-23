import { it, expect, vi } from "vite-plus/test";
import fs from "node:fs/promises";
import {
  catalog,
  chatgpt,
  chatgptSetupStatus,
  inventory,
  setupFailure,
  output,
  profile,
  signedIn,
} from "./chatgpt.mjs";
import { execFile } from "node:child_process";
vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const selected = "gpt-5.5";
const reply = {
  ok: true,
  provider: "openai",
  capability: "model.run",
  transport: "local",
  model: selected,
  outputs: [{ text: '{"answer":"ok","edits":[]}' }],
};
it("requires the dedicated OpenClaw OAuth profile, never API keys or unrelated profiles", () => {
  const saved = { id: profile, provider: "openai", type: "oauth" };
  expect(signedIn({ profiles: [saved] })).toBe(true);
  for (const profiles of [
    [],
    [{ ...saved, type: "api_key" }],
    [{ ...saved, id: "openai:other" }],
    [saved, saved],
  ]) {
    expect(signedIn({ profiles })).toBe(false);
  }
});
it("only offers available GPT models from successful OpenAI discovery", () => {
  const models = [
    { key: "openai/gpt-5.5", available: true },
    { key: "openai/gpt-unavailable", available: false },
    { key: "other/gpt-5.5", available: true },
    { key: "openai/embedding", available: true },
  ];
  expect(catalog({ models })).toEqual([selected]);
  expect(
    catalog({ models, providerOutcomes: [{ provider: "openai", status: "auth-rejected" }] }),
  ).toEqual([]);
  expect(() => output({ ...reply, provider: "other" }, selected)).toThrow();
  expect(() => output({ ...reply, model: "other" }, selected)).toThrow();
});
it("runs only stateless inference with the confirmed prompt on stdin and no API credential", async () => {
  const stdin = { on: vi.fn(), end: vi.fn() };
  execFile.mockImplementationOnce((node, args, options, done) => {
    done(null, JSON.stringify(reply));
    return { stdin };
  });
  const signal = new AbortController().signal;
  expect(await chatgpt(selected, "instructions", "private text", signal)).toBe(
    reply.outputs[0].text,
  );
  const [, args, options] = execFile.mock.calls[0];
  expect(args.slice(1)).toEqual([
    "infer",
    "model",
    "run",
    "--local",
    "--model",
    "openai/" + selected,
    "--prompt-stdin",
    "--json",
  ]);
  expect(options.env).not.toHaveProperty("OPENAI_API_KEY");
  expect(options.signal).toBe(signal);
  expect(stdin.end).toHaveBeenCalledWith("instructions\n\nprivate text");
});

it("requires fresh setup results even when reconnecting to the same models", async () => {
  const root = "/project";
  let models = [selected];
  let written = 10;
  let failed = 10;
  vi.spyOn(fs, "realpath").mockImplementation(async (file) => file);
  vi.spyOn(fs, "stat").mockImplementation(async (file) => ({
    isFile: () => true,
    size: 12,
    mtimeMs: file === inventory ? written : failed,
  }));
  vi.spyOn(fs, "readFile").mockImplementation(async (file) =>
    file === setupFailure ? "certificate" : JSON.stringify(models),
  );
  try {
    expect(await chatgptSetupStatus(root, 20)).toBe("waiting");
    written = 25;
    models = [];
    expect(await chatgptSetupStatus(root, 20)).toBe("waiting");
    models = [selected];
    expect(await chatgptSetupStatus(root, 20)).toBe("connected");
    failed = 30;
    expect(await chatgptSetupStatus(root, 28)).toBe("certificate");
    expect(await chatgptSetupStatus(root, 31)).toBe("waiting");
  } finally {
    vi.restoreAllMocks();
  }
});
