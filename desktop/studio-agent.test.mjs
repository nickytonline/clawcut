import { afterEach, expect, it, vi } from "vite-plus/test";
import { empty } from "../out/model.js";
import { sample } from "../src/sample";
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

function fixture(question = "Summarize the timeline") {
  const agent = { ask: vi.fn(), close: vi.fn() };
  createProjectAgent.mockReturnValue(agent);
  const read = vi.fn(() => ({
    question,
    frame: 0,
    project: empty("Demo"),
    revision: 1,
  }));
  const publish = vi.fn();
  const host = studioAgent({ model: "local", root: "/project", read, publish });
  return { host, read, publish, agent };
}

it("starts only for a validated question, sends local context and returns proposed edits", async () => {
  const { host, read, agent, publish } = fixture("Switch to portrait");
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
  expect(JSON.parse(prompt)).toMatchObject({ question: "Switch to portrait", playhead: 0 });
  expect(prompt).not.toContain("/project");
  await expect(options.networkRequest()).rejects.toThrow("Unavailable");
  await host.close();
  expect(agent.close).toHaveBeenCalledOnce();
});

it.each([
  ["Find pauses", ["c1", "c2"]],
  ["Cut out the silent gaps in the selected clips.", ["c1", "c2"]],
  ["Find pauses across the whole timeline", ["c0", "c1", "c2", "c3"]],
  ["Find pauses in the video clip at the playhead", ["c0"]],
])("resolves %s locally without sending the cut to a model", async (question, clipIds) => {
  const { host, read, publish } = fixture();
  read.mockReturnValueOnce({
    project: sample(),
    revision: 1,
    question,
    frame: 8,
    selected: "c1",
    batch: ["c2", "c1"],
  });
  host.command("ask 1");
  await vi.waitFor(() =>
    expect(publish).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ pauseScan: { clipIds, includeEdges: false } }),
    ),
  );
  expect(localModels).not.toHaveBeenCalled();
  expect(createProjectAgent).not.toHaveBeenCalled();
  await host.close();
});

it("lets the planner ask for quiet edges but keeps target resolution in the host", async () => {
  const { host, read, agent, publish } = fixture();
  read.mockReturnValue({
    project: sample(),
    revision: 1,
    question: "Check these clips for awkward silences, including quiet starts and ends.",
    frame: 8,
    selected: "c1",
    batch: ["c2", "c1"],
  });
  const tool = "media__review_cuts";
  agent.ask
    .mockResolvedValueOnce({ agentCall: { tool, arguments: { includeEdges: true } } })
    .mockResolvedValueOnce({ agentCall: { tool, arguments: { clipId: "c0" } } })
    .mockResolvedValueOnce({ pauseScan: { clipIds: ["c0"], includeEdges: true } });
  host.command("ask 1");
  await vi.waitFor(() =>
    expect(publish).toHaveBeenCalledWith(1, {
      answer: "Finding pauses locally.",
      edits: [],
      pauseScan: { clipIds: ["c1", "c2"], includeEdges: true },
    }),
  );
  expect(agent.ask.mock.calls[0][3].planner).toBe(true);
  expect(JSON.parse(agent.ask.mock.calls[0][0]).reviewScope.clipIds).toEqual(["c2", "c1"]);
  for (const id of [2, 3]) {
    host.command("ask " + id);
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(id, {
        answer: expect.stringContaining("unavailable"),
        edits: [],
      }),
    );
  }
  await host.close();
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
