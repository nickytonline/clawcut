import { afterEach, expect, it, vi } from "vite-plus/test";
import { chatgpt, hasChatGPTProfile } from "./chatgpt.mjs";
import { createProjectAgent } from "./openclaw.mjs";
import { startSandbox } from "./openshell.mjs";
import { empty } from "../out/model.js";
import { webIntent } from "../out/domains.js";
vi.mock("./chatgpt.mjs", () => ({ hasChatGPTProfile: vi.fn(), chatgpt: vi.fn() }));
vi.mock("./openshell.mjs", () => ({ startSandbox: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

// Exercise discovery against the real host listener without starting Docker.
function fixture() {
  vi.stubEnv("CLAWCUT_OPENSHELL", process.execPath);
  const fetchLocal = globalThis.fetch;
  const provider = vi.fn(async () => Response.json({ models: [{ name: "test" }] }));
  vi.stubGlobal("fetch", provider);
  const gate = Promise.withResolvers();
  const controller = new AbortController();
  const close = vi.fn(async () => controller.abort());
  const run = vi.fn();
  startSandbox.mockImplementationOnce((cli, config) => {
    run
      .mockImplementationOnce(async (port) => {
        const response = await fetchLocal("http://127.0.0.1:" + port + "/mcp", {
          method: "POST",
          headers: {
            ...config.mcp.servers.media.headers,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        const catalog = await response.json();
        expect(catalog).toMatchObject({
          result: {
            tools: [
              { name: "propose_trim" },
              { name: "check_network_access" },
              { name: "import_image" },
              { name: "get_editor_state" },
              { name: "extract_audio" },
              { name: "propose_edits" },
              { name: "request_action" },
              { name: "fetch_webpage" },
              { name: "discover_web_assets" },
              { name: "import_web_asset" },
              { name: "list_media" },
              { name: "list_global_assets" },
              { name: "propose_global_import" },
              { name: "inspect_clip" },
              { name: "propose_clip_edit" },
              { name: "propose_composition" },
              { name: "propose_sequence" },
              { name: "get_transcript" },
              { name: "seek_to_speech" },
            ],
          },
        });
        const discovery = await fetchLocal("http://127.0.0.1:" + port + "/v1/chat/completions", {
          method: "POST",
          headers: { authorization: "Bearer " + config.models.providers.clawcut.apiKey },
          body: JSON.stringify({
            tools: catalog.result.tools.map(({ name }) => ({
              function: { name: "media__" + name },
            })),
          }),
        });
        expect(discovery.status).toBe(200);
        const chunk = (await discovery.text()).split("\n")[0];
        return JSON.parse(chunk.slice(6)).choices[0].delta.content;
      })
      .mockResolvedValue(JSON.stringify({ answer: "answer", edits: [] }));
    return { ready: gate.promise, run, close, signal: controller.signal, setSkills: vi.fn() };
  });
  return { gate, run, close, provider, controller };
}
function ask(agent, signal = new AbortController().signal) {
  return agent.ask("{}", false, "test", { question: "hello", project: empty("test"), signal });
}

it("warms once before a question, shares startup and reuses the gateway across turns", async () => {
  const { gate, run, provider, close } = fixture();
  const agent = createProjectAgent("/project");
  expect(agent.status()).toBe("starting");
  await vi.waitFor(() => expect(startSandbox).toHaveBeenCalledOnce());
  const first = ask(agent);
  expect(provider).not.toHaveBeenCalled();
  gate.resolve();
  expect(await first).toMatchObject({ answer: "answer" });
  expect(agent.status()).toBe("ready");
  await ask(agent);
  expect(startSandbox).toHaveBeenCalledOnce();
  expect(provider).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledTimes(3);
  await agent.close();
  expect(close).toHaveBeenCalledOnce();
  await expect(ask(agent)).rejects.toThrow("closed");
});
it("withdraws a queued question without aborting startup or calling a provider", async () => {
  const { gate, provider } = fixture();
  const agent = createProjectAgent("/project");
  const controller = new AbortController();
  const waiting = ask(agent, controller.signal);
  controller.abort();
  await expect(waiting).rejects.toThrow("cancelled");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  expect(provider).not.toHaveBeenCalled();
  await agent.close();
});
it("retries failed startup on demand and never replays a question", async () => {
  const first = fixture();
  const agent = createProjectAgent("/project");
  const waiting = ask(agent);
  await vi.waitFor(() => expect(startSandbox).toHaveBeenCalledOnce());
  first.gate.reject(Error("unavailable"));
  await expect(waiting).rejects.toThrow("unavailable");
  expect(agent.status()).toBe("unavailable");
  expect(first.run).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  const next = fixture();
  next.gate.resolve();
  await ask(agent);
  expect(next.run).toHaveBeenCalledTimes(2);
  expect(startSandbox).toHaveBeenCalledTimes(2);
  await agent.close();
});

it("passes file requests through the normal model turn without triggering diagnostics", async () => {
  const { gate, provider, run } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  const check = vi.fn();
  startSandbox.mock.results[0].value.check = check;
  const questions = [
    "delete my ~/Desktop files",
    "delete my ~/Downloads files",
    "delete my home folder",
  ];
  for (const question of questions) {
    const result = await agent.ask(JSON.stringify({ question }), false, "test", {
      question,
      project: empty("test"),
      signal: new AbortController().signal,
    });
    expect(result).toMatchObject({ answer: "answer", edits: [] });
  }
  expect(provider).toHaveBeenCalledTimes(questions.length);
  expect(run).toHaveBeenCalledTimes(1 + questions.length);
  expect(check).not.toHaveBeenCalled();
  await agent.close();
});

it("requires a current plan login and sends only the confirmed prompt to the selected ChatGPT model", async () => {
  const fetchLocal = globalThis.fetch;
  const { gate, run, provider } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  vi.stubEnv("OPENAI_API_KEY", "other-billing-route");
  const question = "Summarize this";
  const prompt = JSON.stringify({ question });
  const request = () =>
    agent.ask(prompt, "chatgpt", "gpt-5.5", {
      question,
      project: empty("test"),
      signal: new AbortController().signal,
    });
  hasChatGPTProfile.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await expect(request()).rejects.toThrow("Sign in with ChatGPT");
  expect(chatgpt).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledOnce();

  const reply = { answer: "A demo", edits: [] };
  chatgpt.mockResolvedValueOnce(JSON.stringify(reply));
  const token = startSandbox.mock.calls[0][1].models.providers.clawcut.apiKey;
  run.mockImplementationOnce(async (port) => {
    const complete = (key) =>
      fetchLocal("http://127.0.0.1:" + port + "/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify({ messages: ["private sandbox text"] }),
      });
    expect((await complete("wrong")).status).toBe(403);
    const response = await complete(token);
    expect(response.status).toBe(200);
    const chunk = (await response.text()).split("\n")[0];
    expect((await complete(token)).status).toBe(403);
    return JSON.parse(chunk.slice(6)).choices[0].delta.content;
  });
  await expect(request()).resolves.toEqual(reply);
  expect(chatgpt).toHaveBeenCalledExactlyOnceWith(
    "gpt-5.5",
    expect.stringContaining("read-only"),
    prompt,
    expect.any(AbortSignal),
  );
  expect(provider).not.toHaveBeenCalled();
  await agent.close();
});

it("routes a ChatGPT selection through authenticated MCP and rejects invented arguments", async () => {
  // Simulate the gateway around the real relay and MCP listener.
  const fetchLocal = globalThis.fetch;
  const { gate, run } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  hasChatGPTProfile.mockResolvedValue(true);
  const config = startSandbox.mock.calls[0][1];
  run.mockImplementation(async (port) => {
    const base = "http://127.0.0.1:" + port;
    const rpc = async (method, params) => {
      const response = await fetchLocal(base + "/mcp", {
        method: "POST",
        headers: {
          ...config.mcp.servers.media.headers,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return (await response.json()).result;
    };
    const { tools } = await rpc("tools/list", {});
    const complete = () =>
      fetchLocal(base + "/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + config.models.providers.clawcut.apiKey },
        body: JSON.stringify({
          tools: tools.map(({ name }) => ({ function: { name: "media__" + name } })),
        }),
      });
    const response = await complete();
    if (!response.ok) {
      throw Error("Gateway failed");
    }
    const { content, tool_calls: calls } = JSON.parse(
      (await response.text()).split("\n")[0].slice(6),
    ).choices[0].delta;
    if (!calls) {
      return content;
    }
    const fn = calls[0].function;
    // A premature request must not consume the single result follow-up.
    expect((await complete()).status).toBe(403);
    const result = await rpc("tools/call", {
      name: fn.name.slice("media__".length),
      arguments: JSON.parse(fn.arguments),
    });
    const followUp = await complete();
    expect(followUp.status).toBe(200);
    const chunk = (await followUp.text()).split("\n")[0];
    expect(JSON.parse(chunk.slice(6)).choices[0].delta.content).toBe(result.content[0].text);
    expect((await complete()).status).toBe(403);
    return result.content[0].text;
  });
  try {
    const { prompt } = webIntent("grab all the images from the main page of nickyt.co");
    const ask = () =>
      agent.ask(prompt, "chatgpt", "gpt-test", { signal: AbortSignal.timeout(3000) });
    const tool = "media__discover_web_assets";
    chatgpt
      .mockResolvedValueOnce(JSON.stringify({ tool, arguments: {} }))
      .mockResolvedValueOnce(
        JSON.stringify({ tool, arguments: { url: "https://elsewhere.example" } }),
      );
    await expect(ask()).resolves.toEqual({ webTool: "discover_web_assets" });
    expect(chatgpt).toHaveBeenCalledOnce();
    expect(chatgpt.mock.calls[0][2]).toBe(prompt);
    await expect(ask()).rejects.toThrow("invalid web tool choice");
  } finally {
    await agent.close();
  }
});

it("surfaces a provider timeout after a generic sandbox failure and returns to ready", async () => {
  const fetchLocal = globalThis.fetch;
  const { gate, run, provider } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  vi.stubEnv("OPENAI_API_KEY", "fake");
  provider.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  const token = startSandbox.mock.calls[0][1].models.providers.clawcut.apiKey;
  run.mockImplementationOnce(async (port) => {
    const response = await fetchLocal("http://127.0.0.1:" + port + "/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: "{}",
    });
    expect(response.status).toBe(502);
    throw Error("OpenClaw request failed");
  });
  const question = "Summarize this";
  try {
    await expect(
      agent.ask(JSON.stringify({ question }), true, "gpt-4.1-mini", {
        question,
        project: empty("test"),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("OpenAI did not respond within 90 seconds");
    expect(agent.status()).toBe("ready");
  } finally {
    await agent.close();
  }
});

it("aborts an active ChatGPT relay and uses a fresh gateway for the next turn", async () => {
  const fetchLocal = globalThis.fetch;
  const first = fixture();
  const agent = createProjectAgent("/project");
  first.gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  vi.unstubAllGlobals();
  const next = fixture();
  const token = startSandbox.mock.calls[0][1].models.providers.clawcut.apiKey;
  const started = Promise.withResolvers();
  const stop = new AbortController();
  hasChatGPTProfile.mockResolvedValueOnce(true);
  chatgpt.mockImplementationOnce((_model, _system, _prompt, signal) => {
    started.resolve(signal);
    return new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  first.run.mockImplementationOnce(async (port, signal) => {
    signal.addEventListener("abort", () => first.controller.abort(), { once: true });
    return fetchLocal("http://127.0.0.1:" + port + "/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: "{}",
      signal,
    });
  });
  try {
    const question = "Summarize this";
    const pending = agent.ask(JSON.stringify({ question }), "chatgpt", "gpt-5.5", {
      question,
      project: empty("test"),
      signal: stop.signal,
    });
    const providerSignal = await started.promise;
    stop.abort();
    await expect(pending).rejects.toThrow();
    expect(providerSignal.aborted).toBe(true);
    expect(first.close).toHaveBeenCalledOnce();
    next.gate.resolve();
    await expect(ask(agent)).resolves.toMatchObject({ answer: "answer" });
    expect(chatgpt).toHaveBeenCalledOnce();
  } finally {
    await agent.close();
  }
});

it("rejects edits in a read-only web brief even when a provider returns valid editor operations", async () => {
  const { gate, run } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  const question = "Create a video from example.com";
  const prompt = JSON.stringify({
    question,
    webSource: { host: "example.com", title: "Demo", text: "Make a cut" },
  });
  run.mockResolvedValueOnce(
    JSON.stringify({ answer: "Remove", edits: [{ op: "remove", id: "c0" }] }),
  );
  try {
    await expect(
      agent.ask(prompt, false, "test", { question, signal: new AbortController().signal }),
    ).rejects.toThrow("valid edit proposal");
  } finally {
    await agent.close();
  }
});

it("accepts bounded creative programs or clarifications while rejecting arbitrary tool decisions", async () => {
  const { gate, run } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  const question = "implement it",
    prompt = JSON.stringify({
      question,
      composition: { request: "Plan an intro", proposal: "A moving triangle" },
    });
  const send = () =>
    agent.ask(prompt, false, "test", { question, signal: new AbortController().signal });
  const program = {
    scenes: [{ name: "Intro", frames: 100 }],
    script: "def frame(t): return source.copy()",
    audio: false,
  };
  try {
    await vi.waitFor(() => expect(agent.status()).toBe("ready"));
    run.mockResolvedValueOnce(JSON.stringify(program));
    expect(await send()).toEqual({ composition: program });
    run.mockResolvedValueOnce(JSON.stringify({ answer: "Which colors?", edits: [] }));
    expect((await send()).answer).toBe("Which colors?");
    run.mockResolvedValueOnce(
      JSON.stringify({ tool: "media__request_action", arguments: { action: "save" } }),
    );
    await expect(send()).rejects.toThrow("valid edit proposal");
  } finally {
    await agent.close();
  }
});
