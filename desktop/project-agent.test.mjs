import { once } from "node:events";
import { createServer } from "node:http";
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
  const config = startSandbox.mock.calls[0][1];
  // OpenClaw migrates even a disabled legacy heartbeat on every fresh sandbox.
  expect(config.agents.defaults).not.toHaveProperty("heartbeat");
  expect(config.cron.enabled).toBe(false);
  const first = ask(agent);
  expect(run).not.toHaveBeenCalled();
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
it("keeps the agent unavailable if a live gateway answers without discovering tools", async () => {
  const { gate, run, provider, close } = fixture();
  const agent = createProjectAgent("/project");
  await vi.waitFor(() => expect(startSandbox).toHaveBeenCalledOnce());
  run.mockReset().mockResolvedValue(JSON.stringify({ answer: "ready", edits: [] }));
  const first = ask(agent);
  gate.resolve();
  await expect(first).rejects.toThrow("MCP discovery failed");
  expect(agent.status()).toBe("unavailable");
  expect(provider).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  await agent.close();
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

it("surfaces a provider timeout instead of the Gateway answer and returns to ready", async () => {
  const fetchLocal = globalThis.fetch;
  const { gate, run, provider } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  vi.stubEnv("OPENAI_API_KEY", "fake");
  provider.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  const token = startSandbox.mock.calls[0][1].models.providers.clawcut.apiKey;
  let relayStatus;
  run.mockImplementationOnce(async (port) => {
    const response = await fetchLocal("http://127.0.0.1:" + port + "/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + token },
      body: "{}",
    });
    relayStatus = response.status;
    return JSON.parse((await response.text()).split("\n")[0].slice(6)).choices[0].delta.content;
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
    // A 5xx would make the Gateway retry this finished turn.
    expect(relayStatus).toBe(200);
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

// Follows OpenClaw 2026.12.14: retry a 5xx, read 403 as a rejected key and
// refuse later turns. Provider requests go to a fake loopback server.
async function gatewayFixture() {
  const fetchLocal = globalThis.fetch;
  const { gate, run, provider, controller } = fixture();
  const agent = createProjectAgent("/project");
  gate.resolve();
  await vi.waitFor(() => expect(agent.status()).toBe("ready"));
  vi.stubEnv("OPENAI_API_KEY", "fake");
  hasChatGPTProfile.mockResolvedValue(true);

  const upstream = { respond: undefined, requests: 0 };
  const server = createServer((req, res) => {
    upstream.requests++;
    req.resume();
    upstream.respond(res);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const closed = createServer();
  await once(closed.listen(0, "127.0.0.1"), "listening");
  const refused = "http://127.0.0.1:" + closed.address().port;
  await once(closed.close(), "close");
  const base = "http://127.0.0.1:" + server.address().port;
  const target = () => (upstream.refuse ? refused : base);
  provider.mockImplementation(async (url, options) =>
    String(url).endsWith("/api/tags")
      ? Response.json({ models: [{ name: "test" }] })
      : fetchLocal(target(), options),
  );
  chatgpt.mockImplementation(async (_model, _system, _prompt, signal) => {
    const response = await fetchLocal(target(), { signal });
    if (!response.ok) {
      throw Error("private");
    }
    return (await response.json()).choices[0].message.content;
  });

  const gateway = {
    disabled: false,
    statuses: [],
    before: undefined,
    after: undefined,
    answer: undefined,
  };
  run.mockImplementation(async (port) => {
    if (gateway.disabled) {
      throw Error("OpenClaw request failed");
    }
    const config = startSandbox.mock.lastCall[1];
    const relay = "http://127.0.0.1:" + port;
    const rpc = async (method, params) => {
      const response = await fetchLocal(relay + "/mcp", {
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
    const complete = (path = "/v1/chat/completions", overrides) =>
      fetchLocal(relay + path, {
        method: "POST",
        headers: { Authorization: "Bearer " + config.models.providers.clawcut.apiKey },
        body: JSON.stringify({
          tools: tools.map(({ name }) => ({ function: { name: "media__" + name } })),
        }),
        ...overrides,
      });
    const send = async () => {
      let response = await complete();
      gateway.statuses.push(response.status);
      if (response.status >= 500) {
        response = await complete();
        gateway.statuses.push(response.status);
      }
      if (response.status === 403) {
        gateway.disabled = true;
      }
      if (!response.ok) {
        throw Error("OpenClaw request failed");
      }
      return JSON.parse((await response.text()).split("\n")[0].slice(6)).choices[0].delta;
    };
    await gateway.before?.(complete);
    let delta = await send();
    if (delta.tool_calls) {
      const call = delta.tool_calls[0].function;
      await rpc("tools/call", {
        name: call.name.slice("media__".length),
        arguments: JSON.parse(call.arguments),
      });
      delta = await send();
    }
    await gateway.after?.(complete);
    return gateway.answer ?? delta.content;
  });
  return {
    agent,
    upstream,
    gateway,
    controller,
    ask: (remote, { planner = true, signal = new AbortController().signal } = {}) => {
      const question = "Summarize this";
      const options = { question, project: empty("test"), planner, signal };
      return agent.ask(JSON.stringify({ question }), remote, "test", options);
    },
    close: async () => {
      await agent.close();
      server.closeAllConnections();
      await once(server.close(), "close");
    },
  };
}
const message = (value) => (res) =>
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }));
const healthy = message({ answer: "done", edits: [] });
const status = (code) => (res) => res.writeHead(code).end("private provider detail");
const failures = {
  "a refused connection": undefined,
  "a connection dropped mid-body": (res) => {
    res.writeHead(200, { "Content-Length": 1000 });
    res.write('{"choices":');
    setTimeout(() => res.destroy(), 10);
  },
  "HTTP 401": status(401),
  "HTTP 429": status(429),
  "HTTP 500": status(500),
  "a silent provider": () => {},
};
const routes = [
  ["Ollama", false, "Ollama could not complete the request"],
  ["OpenAI", true, "OpenAI could not complete the request"],
  [
    "ChatGPT",
    "chatgpt",
    "ChatGPT could not complete the request. Check your connection or sign in",
  ],
];

it.each(
  routes.flatMap(([name, remote, error]) =>
    Object.keys(failures).flatMap((kind) =>
      [false, true].map((later) => ({
        name,
        remote,
        error,
        kind,
        later,
        when: later ? "after a tool call" : "on the first step",
      })),
    ),
  ),
)(
  "reports $kind from $name $when and answers the next request",
  async ({ name, remote, error, kind, later }) => {
    const { agent, upstream, gateway, ask, close } = await gatewayFixture();
    const timeout = globalThis.setTimeout;
    // Shorten only the relay deadline. The message still names the real limit.
    vi.stubGlobal("setTimeout", (fn, ms, ...args) =>
      timeout(fn, ms === 270_000 || ms === 90_000 ? 100 : ms, ...args),
    );
    try {
      let requests = 0;
      if (later) {
        upstream.respond = message({ tool: "media__list_media", arguments: {} });
        await expect(ask(remote)).resolves.toMatchObject({
          agentCall: { tool: "media__list_media" },
        });
        requests++;
      }
      upstream.respond = failures[kind];
      upstream.refuse = !failures[kind];
      await expect(ask(remote)).rejects.toThrow(
        kind === "a silent provider" ? name + " did not respond within" : error,
      );
      requests += upstream.refuse ? 0 : 1;
      expect(upstream.requests).toBe(requests);
      expect(agent.status()).toBe("ready");

      upstream.refuse = false;
      upstream.respond = healthy;
      await expect(ask(remote)).resolves.toEqual({ answer: "done", edits: [] });
      expect(upstream.requests).toBe(requests + 1);
      expect(gateway.statuses.every((code) => code === 200)).toBe(true);
    } finally {
      await close();
    }
  },
);

// Closing the replaced sandbox must not mark the new one as failed.
const replaceSandbox = () => {
  const { run } = startSandbox.mock.results.at(-1).value;
  const controller = new AbortController();
  startSandbox.mockImplementationOnce(() => ({
    run,
    ready: Promise.resolve(),
    signal: controller.signal,
    setSkills: vi.fn(),
    close: vi.fn(async () => controller.abort()),
  }));
};
// The Gateway leaves out a server's tools while it cannot reach it.
const withoutTools = (complete) =>
  complete("/v1/chat/completions", { body: JSON.stringify({ tools: [] }) }).then(() => {
    throw Error("OpenClaw request failed");
  });
it.each(routes)(
  "reconnects missing editing tools once before %s gets a prompt",
  async (_n, remote) => {
    const { upstream, gateway, ask, close } = await gatewayFixture();
    try {
      upstream.respond = healthy;
      gateway.before = async (complete) => {
        gateway.before = undefined;
        await withoutTools(complete);
      };
      replaceSandbox();
      const starts = startSandbox.mock.calls.length;
      await expect(ask(remote)).resolves.toEqual({ answer: "done", edits: [] });
      expect(startSandbox).toHaveBeenCalledTimes(starts + 1);
      expect(upstream.requests).toBe(1);

      // A second failure is reported. It never restarts in a loop.
      gateway.before = withoutTools;
      replaceSandbox();
      await expect(ask(remote)).rejects.toThrow("could not connect to Clawcut's editing tools");
      expect(startSandbox).toHaveBeenCalledTimes(starts + 2);
      expect(upstream.requests).toBe(1);
    } finally {
      await close();
    }
  },
);

it("handles a malformed provider body without disabling the Gateway key", async () => {
  const { upstream, gateway, ask, close } = await gatewayFixture();
  try {
    upstream.respond = (res) => res.end("<html>");
    // The planner can ask again. A turn without tools has no such step.
    await expect(ask(false)).resolves.toEqual({ invalidDecision: true });
    await expect(ask(true)).resolves.toEqual({ invalidDecision: true });
    await expect(ask("chatgpt")).resolves.toEqual({ invalidDecision: true });
    await expect(ask(true, { planner: false })).rejects.toThrow("OpenAI could not complete");
    await expect(ask("chatgpt", { planner: false })).rejects.toThrow("ChatGPT could not complete");
    upstream.respond = healthy;
    await expect(ask(false)).resolves.toMatchObject({ answer: "done" });
    expect(gateway.disabled).toBe(false);
  } finally {
    await close();
  }
});

it("still refuses invalid requests around a failed turn and never replays it", async () => {
  const { upstream, gateway, ask, close } = await gatewayFixture();
  const refuse = async (complete) => {
    for (const args of [
      [undefined, { headers: {} }],
      [undefined, { headers: { Authorization: "Bearer wrong" } }],
      [undefined, { method: "PUT" }],
      ["/v1/models"],
    ]) {
      codes.push((await complete(...args)).status);
    }
  };
  const codes = [];
  gateway.before = refuse;
  gateway.after = async (complete) => {
    await refuse(complete);
    codes.push((await complete()).status);
  };
  try {
    upstream.respond = status(500);
    await expect(ask(false)).rejects.toThrow("Ollama could not complete");
    expect(codes).toEqual(Array(9).fill(403));
    expect(upstream.requests).toBe(1);
  } finally {
    await close();
  }
});

it("never returns an edit the Gateway reports for a failed turn", async () => {
  const { upstream, gateway, ask, close } = await gatewayFixture();
  gateway.answer = JSON.stringify({ answer: "Remove", edits: [{ op: "remove", id: "c0" }] });
  try {
    upstream.respond = status(500);
    await expect(ask(false)).rejects.toThrow("Ollama could not complete");
  } finally {
    await close();
  }
});

it("closes the model response without an answer when the person cancels", async () => {
  const { upstream, gateway, controller, ask, close } = await gatewayFixture();
  const stop = new AbortController();
  const received = Promise.withResolvers();
  upstream.respond = () => received.resolve();
  try {
    const pending = ask(false, { signal: stop.signal });
    await received.promise;
    // The Gateway request has no signal, so only the relay can end it.
    stop.abort();
    await expect(pending).rejects.not.toThrow("could not complete");
    expect(gateway.statuses).toEqual([]);
    expect(controller.signal.aborted).toBe(false);
  } finally {
    await close();
  }
});
