import { afterEach, expect, it, vi } from "vite-plus/test";
import { createProjectAgent } from "./openclaw.mjs";
import { startSandbox } from "./openshell.mjs";
import { empty } from "../out/model.js";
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
        expect(await response.json()).toMatchObject({
          result: {
            tools: [
              { name: "propose_trim" },
              { name: "check_network_access" },
              { name: "import_image" },
              { name: "get_editor_state" },
              { name: "propose_edits" },
              { name: "request_action" },
            ],
          },
        });
        return JSON.stringify({ answer: "ready", edits: [] });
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
