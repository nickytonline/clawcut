// @vitest-environment jsdom
import { useEditorMcpBridge } from "./useEditorMcpBridge";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import { createActor } from "xstate";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { agentReview } from "./agent-review";
import { projectOperation } from "./project-operation";
import { useDesktopCommands, useMediaJobEvents } from "./useDesktopEvents";
import { useProjectBootstrap } from "./useProjectBootstrap";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return () => vi.unstubAllGlobals();
});

it("keeps the menu subscription current and scopes media jobs to the active project", async () => {
  const review = createActor(agentReview).start();
  review.send({ type: "ASK", request: "one" });
  const unsubscribe = vi.fn();
  const stopJobs = vi.fn();
  const listen = vi.fn((_handle: (action: string) => void) => unsubscribe);
  const onMediaJob = vi.fn((_handle: (job: unknown) => void) => stopJobs);
  vi.stubGlobal("desktop", { listen, onMediaJob });
  const command = vi.fn<(session: string, action: string) => void>();
  function Host({ session }: { session: string }) {
    useDesktopCommands((action) => command(session, action));
    useMediaJobEvents(session, review);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Host session="a" />));
    await act(async () => root.render(<Host session="b" />));
    expect(listen).toHaveBeenCalledTimes(1);
    listen.mock.calls[0][0]("save");
    expect(command).toHaveBeenCalledWith("b", "save");
    expect(stopJobs).toHaveBeenCalledTimes(1);
    const job = {
      session: "b",
      request: "one",
      job: "two",
      clipId: "clip",
      mode: "first_half",
      phase: "running",
    };
    const receive = onMediaJob.mock.calls[1][0];
    receive({ ...job, session: "a" });
    receive({ ...job, phase: "invalid" });
    expect(review.getSnapshot().context.job).toBeUndefined();
    receive(job);
    expect(review.getSnapshot().context.job).toEqual(job);
  } finally {
    await act(async () => root.unmount());
    review.stop();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(stopJobs).toHaveBeenCalledTimes(2);
});

it("starts one desktop session in Strict Mode and releases the project on an invalid response", async () => {
  const operations = createActor(projectOperation).start();
  const invoke = vi.fn(async () => ({ id: "missing-project" }));
  vi.stubGlobal("desktop", { invoke });
  const open = vi.fn();
  const fail = vi.fn();
  function Host() {
    useProjectBootstrap(operations, open, fail);
    return null;
  }
  const client = createDesktopQueryClient();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <QueryClientProvider client={client}>
            <Host />
          </QueryClientProvider>
        </StrictMode>,
      ),
    );
    expect(invoke).toHaveBeenCalledExactlyOnceWith("bootstrap");
    expect(open).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledTimes(1);
    expect(operations.getSnapshot().matches("idle")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    operations.stop();
  }
});

const session = crypto.randomUUID();
const request = crypto.randomUUID();
const read = { session, request, call: { name: "get_editor_state", arguments: {} } };
const write = { session, request, call: { name: "set_theme", arguments: { theme: "dark" } } };

it("keeps one MCP listener through edits and rejects commands from stale revisions", async () => {
  const unsubscribe = vi.fn();
  const onEditorCall = vi.fn((_handle: (message: unknown) => void) => unsubscribe);
  const invoke = vi.fn(async () => true);
  vi.stubGlobal("desktop", { onEditorCall, invoke });
  const dispatch = vi.fn();
  function Host({ revision, selected }: { revision: string; selected: string }) {
    useEditorMcpBridge({ session, revision, busy: false, read: () => ({ selected }), dispatch });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  try {
    await act(async () => root.render(<Host revision={first} selected="one" />));
    const receive = onEditorCall.mock.calls[0][0];
    await act(async () => root.render(<Host revision={second} selected="two" />));
    expect(onEditorCall).toHaveBeenCalledTimes(1);
    receive({ ...read, session: crypto.randomUUID() });
    expect(invoke).not.toHaveBeenCalled();
    receive(read);
    expect(invoke).toHaveBeenLastCalledWith("editorResult", {
      id: session,
      request,
      value: { revision: second, selected: "two" },
    });
    receive({ ...write, revision: first });
    expect(invoke).toHaveBeenLastCalledWith("editorResult", {
      id: session,
      request,
      value: { error: "stale" },
    });
    expect(dispatch).not.toHaveBeenCalled();
    receive({ ...write, revision: second });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
