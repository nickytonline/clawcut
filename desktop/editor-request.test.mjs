import { expect, it, vi } from "vite-plus/test";
import { editorBridge } from "./editor-mcp.mjs";

function fixture() {
  const first = { id: crypto.randomUUID() };
  let active = first;
  const messages = [];
  const bridge = editorBridge(
    () => active,
    (packet) => messages.push(packet),
  );
  function switchProject(request) {
    const previous = active;
    active = { id: crypto.randomUUID() };
    bridge.retire(previous, active, request);
    return active;
  }
  return { bridge, first, messages, switchProject };
}

it("immediately releases all eight pending requests on a project switch", async () => {
  const { bridge, messages, first, switchProject } = fixture();
  const read = () => bridge.call({ name: "get_editor_state", arguments: {} });
  const results = Promise.allSettled(Array.from({ length: 8 }, read));
  await expect(read()).rejects.toThrow("Editor busy");
  const next = switchProject();
  const fresh = read();
  expect(messages).toHaveLength(9);
  bridge.reply(first, messages[0].request, { error: "busy" });
  bridge.reply(next, messages[8].request, { error: "stale" });
  await expect(fresh).rejects.toThrow("Stale revision");
  for (const result of await results) {
    expect(result.status).toBe("rejected");
    expect(result.reason.message).toContain("project changed");
  }
});

it.each(["open_project", "create_project"])(
  "only hands off the triggering %s request",
  async (name) => {
    const { bridge, messages, first, switchProject } = fixture();
    const open = () => bridge.call({ name, arguments: { path: "/demo" } });
    const accepted = open();
    const competing = open();
    const { request } = messages[0];
    const next = switchProject(request);
    bridge.reply(first, request, { status: "opened" });
    bridge.reply(next, request, { status: "applied" });
    bridge.reply(next, request, { status: "opened" });
    await expect(competing).rejects.toThrow("project changed");
    await expect(accepted).resolves.toEqual({ status: "opened" });
    const abandoned = open();
    switchProject(messages.at(-1).request);
    switchProject();
    await expect(abandoned).rejects.toThrow("project changed");
  },
);

it("releases cancelled and timed out requests and ignores late replies", async () => {
  vi.useFakeTimers();
  try {
    const { bridge, first, messages } = fixture();
    const abort = new AbortController();
    const call = { name: "get_editor_state", arguments: {} };
    const result = bridge.call(call, undefined, abort.signal);
    abort.abort();
    await expect(result).rejects.toThrow("expired");
    const retry = bridge.call(call);
    bridge.reply(first, messages[0].request, { error: "busy" });
    vi.advanceTimersByTime(5000);
    await expect(retry).rejects.toThrow("expired");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
