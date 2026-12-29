import { afterEach, expect, it, vi } from "vite-plus/test";
import { empty } from "../out/model.js";
import { createProjectAgent, localModels } from "./openclaw.mjs";
import { studioAgent } from "./studio-agent.mjs";

vi.mock("./openclaw.mjs", () => ({
  localModels: vi.fn(async () => ["local"]),
  createProjectAgent: vi.fn(),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

function fixture() {
  const agent = { ask: vi.fn(), close: vi.fn() };
  createProjectAgent.mockReturnValue(agent);
  const read = vi.fn(() => ({
    question: "Summarize the timeline",
    frame: 0,
    project: empty("Demo"),
    revision: 1,
  }));
  const publish = vi.fn();
  const host = studioAgent({ model: "local", root: "/project", read, publish });
  return { host, read, publish, agent };
}

it("starts only for a validated question, sends local context and returns proposed edits", async () => {
  const { host, read, agent, publish } = fixture();
  const response = { answer: "Review this change.", edits: [{ op: "portrait", portrait: true }] };
  agent.ask.mockResolvedValue(response);
  host.command("ask ../bad");
  expect(read).not.toHaveBeenCalled();
  expect(createProjectAgent).not.toHaveBeenCalled();
  host.command("ask 1");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(1, response));
  expect(createProjectAgent).toHaveBeenCalledWith("/project", undefined, []);
  const [prompt, remote, model, options] = agent.ask.mock.calls[0];
  expect([remote, model]).toEqual([false, "local"]);
  expect(JSON.parse(prompt)).toMatchObject({ question: "Summarize the timeline", playhead: 0 });
  expect(prompt).not.toContain("/project");
  await expect(options.networkRequest()).rejects.toThrow("Unavailable");
  await host.close();
  expect(agent.close).toHaveBeenCalledOnce();
});

it("ignores duplicate and stale requests, aborts cancellation and allows a fresh retry", async () => {
  const { host, agent, publish } = fixture();
  const gate = Promise.withResolvers();
  agent.ask.mockReturnValueOnce(gate.promise).mockResolvedValueOnce({ answer: "Ready", edits: [] });
  host.command("ask 1");
  host.command("ask 2");
  await vi.waitFor(() => expect(agent.ask).toHaveBeenCalledOnce());
  const { signal } = agent.ask.mock.calls[0][3];
  host.command("cancel 2");
  expect(signal.aborted).toBe(false);
  host.command("cancel 1");
  expect(signal.aborted).toBe(true);
  gate.resolve({ answer: "Late", edits: [] });
  host.command("ask 1");
  host.command("ask 3");
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(3, { answer: "Ready", edits: [] }));
  expect(publish).toHaveBeenCalledOnce();
  await host.close();
});

it("rejects malformed input, unavailable models and unsupported tool responses", async () => {
  const { host, read, agent, publish } = fixture();
  read.mockReturnValueOnce({ project: {} });
  localModels.mockResolvedValueOnce([]);
  agent.ask.mockResolvedValue({ answer: "Bad", edits: [{ op: "save" }] });
  for (const id of [1, 2, 3]) {
    host.command("ask " + id);
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(id, {
        answer: expect.stringContaining("unavailable"),
        edits: [],
      }),
    );
  }
  expect(agent.ask).toHaveBeenCalledOnce();
  await host.close();
});

it("aborts a turn after its deadline and closes the sandbox", async () => {
  vi.useFakeTimers();
  const { host, agent, publish } = fixture();
  agent.ask.mockReturnValue(new Promise(() => {}));
  host.command("ask 1");
  await vi.advanceTimersByTimeAsync(180_000);
  expect(agent.ask.mock.calls[0][3].signal.aborted).toBe(true);
  expect(publish).toHaveBeenCalledWith(1, { answer: "OpenClaw timed out.", edits: [] });
  await host.close();
});
