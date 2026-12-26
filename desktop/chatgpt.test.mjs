import { it, expect, vi, describe, afterEach } from "vite-plus/test";
import fs from "node:fs/promises";
import {
  catalog,
  forgetChatGPTProfile,
  hasChatGPTProfile,
  warmChatGPTProfile,
  verifyChatGPTProfile,
  chatgpt,
  chatgptSetupStatus,
  inventory,
  setupFailure,
  output,
  profile,
  signedIn,
} from "./chatgpt.mjs";
import { execFile } from "node:child_process";
import { planOnly, savedSignIn } from "./chatgpt-signin.mjs";
vi.mock("node:child_process", () => ({ execFile: vi.fn() }));
vi.mock("./chatgpt-signin.mjs", () => ({
  planOnly: vi.fn(() => true),
  savedSignIn: vi.fn(() => "saved"),
}));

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

function files() {
  const stat = { isFile: () => true, ctimeNs: 1n };
  vi.spyOn(fs, "lstat").mockImplementation(async () => stat);
  return stat;
}

describe("ChatGPT profile verification", () => {
  const valid = { profiles: [{ id: profile, provider: "openai", type: "oauth" }] };
  const stdin = { on: vi.fn(), end: vi.fn() };
  function respond(data = valid) {
    execFile.mockImplementationOnce((node, args, options, done) => {
      done(null, JSON.stringify(data));
      return { stdin };
    });
  }
  function busy(output) {
    execFile.mockImplementationOnce((node, args, options, done) => {
      done(Error("exit 1"), "", output);
      return { stdin };
    });
  }
  afterEach(() => {
    forgetChatGPTProfile();
    execFile.mockReset();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("reuses only a successful check for five minutes and checks setup independently", async () => {
    vi.useFakeTimers();
    files();
    respond();
    respond();
    respond({ profiles: [] });
    respond();
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    vi.advanceTimersByTime(299_999);
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    expect(execFile).toHaveBeenCalledOnce();
    await expect(verifyChatGPTProfile()).resolves.toBe(true);
    vi.advanceTimersByTime(1);
    await expect(hasChatGPTProfile()).resolves.toBe(false);
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    expect(execFile).toHaveBeenCalledTimes(4);
  });
  it("checks a replaced profile store before use and refuses an API key", async () => {
    const stat = files();
    respond();
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    stat.ctimeNs++;
    respond({ profiles: [{ ...valid.profiles[0], type: "api_key" }] });
    await expect(hasChatGPTProfile()).resolves.toBe(false);
    expect(execFile).toHaveBeenCalledTimes(2);
  });
  it("checks every time on an unknown store layout", async () => {
    vi.spyOn(fs, "lstat").mockRejectedValue(Error("unavailable"));
    respond();
    respond({ profiles: [] });
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    await expect(hasChatGPTProfile()).resolves.toBe(false);
  });
  it("refuses a ChatGPT sign-in when the config can route it to the paid API", async () => {
    files();
    planOnly.mockReturnValueOnce(false);
    respond();
    await expect(hasChatGPTProfile()).resolves.toBe(false);
  });
  it("checks every time when the saved sign-in cannot be read", async () => {
    files();
    savedSignIn.mockImplementation(() => {
      throw Error("database is locked");
    });
    try {
      respond();
      respond({ profiles: [] });
      await expect(hasChatGPTProfile()).resolves.toBe(true);
      await expect(hasChatGPTProfile()).resolves.toBe(false);
    } finally {
      savedSignIn.mockImplementation(() => "saved");
    }
  });
  it("retries only the check, once, while another OpenClaw process holds its database", async () => {
    const held = "OpenClaw state is undergoing offline maintenance by sqlite-maintenance";
    busy(held);
    respond();
    await expect(verifyChatGPTProfile()).resolves.toBe(true);
    busy(held);
    busy(held);
    await expect(verifyChatGPTProfile()).rejects.toThrow("could not access ChatGPT");
    expect(execFile).toHaveBeenCalledTimes(4);
    busy("session expired");
    await expect(verifyChatGPTProfile()).rejects.toThrow("sign in again");
    busy(held);
    // A prompt is never sent twice.
    await expect(chatgpt(selected, "instructions", "question")).rejects.toThrow("sign in again");
    expect(execFile).toHaveBeenCalledTimes(6);
    busy(held);
    const stop = new AbortController();
    const stopped = verifyChatGPTProfile(stop.signal);
    stop.abort();
    await expect(stopped).rejects.toMatchObject({ name: "AbortError" });
    expect(execFile).toHaveBeenCalledTimes(7);
  });
  it("shares a warmup and lets one caller cancel while another waits", async () => {
    files();
    let finish;
    execFile.mockImplementationOnce((node, args, options, done) => {
      finish = () => done(null, JSON.stringify(valid));
      return { stdin };
    });
    warmChatGPTProfile();
    await vi.waitFor(() => expect(finish).toBeDefined());
    const stop = new AbortController();
    const first = hasChatGPTProfile(stop.signal);
    const second = hasChatGPTProfile();
    stop.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    finish();
    await expect(second).resolves.toBe(true);
    expect(execFile).toHaveBeenCalledOnce();
  });
  it("does not authorize with a result from before a sign-out during the check", async () => {
    const stat = files();
    execFile.mockImplementationOnce((node, args, options, done) => {
      stat.ctimeNs++;
      done(null, JSON.stringify(valid));
      return { stdin };
    });
    respond({ profiles: [] });
    await expect(hasChatGPTProfile()).resolves.toBe(false);
  });
  it("rechecks cached success when reconnect clears it during the final file check", async () => {
    const stat = files();
    respond();
    await expect(hasChatGPTProfile()).resolves.toBe(true);
    let reads = 0;
    fs.lstat.mockImplementation(async (file) => {
      if (file === inventory && ++reads === 2) {
        forgetChatGPTProfile();
      }
      return stat;
    });
    respond({ profiles: [] });
    await expect(hasChatGPTProfile()).resolves.toBe(false);
    expect(execFile).toHaveBeenCalledTimes(2);
  });
  it("drops verification on inference failure without retrying on an API key", async () => {
    files();
    vi.stubEnv("OPENAI_API_KEY", "other-billing-route");
    try {
      respond();
      await expect(hasChatGPTProfile()).resolves.toBe(true);
      execFile.mockImplementationOnce((node, args, options, done) => {
        done(Error("session expired"));
        return { stdin };
      });
      await expect(chatgpt(selected, "instructions", "question")).rejects.toThrow("sign in again");
      expect(execFile.mock.lastCall[2].env).not.toHaveProperty("OPENAI_API_KEY");
      respond({ profiles: [] });
      await expect(hasChatGPTProfile()).resolves.toBe(false);
      expect(execFile).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
