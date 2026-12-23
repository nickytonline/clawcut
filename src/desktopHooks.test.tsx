// @vitest-environment jsdom
import { useEditorMcpBridge } from "./useEditorMcpBridge";
import { act, StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import { createActor } from "xstate";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { agentReview } from "./agent-review";
import { sample } from "./sample";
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

async function mountBootstrap() {
  const pending = Promise.withResolvers<unknown>();
  const invoke = vi.fn(() => pending.promise);
  vi.stubGlobal("desktop", { invoke });
  const open = vi.fn();
  const fail = vi.fn();
  function Host() {
    const [state] = useProjectBootstrap(() => true, open, fail);
    return state.value;
  }
  const client = createDesktopQueryClient();
  const el = document.createElement("div");
  const root = createRoot(el);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    client.clear();
  });
  const render = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <QueryClientProvider client={client}>
            <Host />
          </QueryClientProvider>
        </StrictMode>,
      ),
    );
  await render();
  expect(el.textContent).toBe("bootstrapping");
  return {
    pending,
    invoke,
    open,
    fail,
    render,
    el,
    unmount: () => act(async () => root.render(null)),
  };
}

it("opens one desktop session across Strict Mode replay and rerenders", async () => {
  const { pending, invoke, open, fail, render, el } = await mountBootstrap();
  await render();
  const project = sample();
  await act(async () => pending.resolve({ id: "starter", project }));
  await render();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("bootstrap");
  expect(open).toHaveBeenCalledExactlyOnceWith(project, "starter");
  expect(fail).not.toHaveBeenCalled();
  expect(el.textContent).toBe("idle");
});

it.each(["invalid", "rejected", "empty"])(
  "releases the project after an %s bootstrap response",
  async (outcome) => {
    const { pending, invoke, open, fail, el } = await mountBootstrap();
    await act(async () => {
      if (outcome === "rejected") {
        pending.reject(Error("Cannot open starter"));
      } else {
        pending.resolve(outcome === "invalid" ? { id: "missing-project" } : null);
      }
    });
    expect(invoke).toHaveBeenCalledExactlyOnceWith("bootstrap");
    expect(open).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledTimes(outcome === "empty" ? 0 : 1);
    expect(el.textContent).toBe("idle");
  },
);

it.each(["success", "failure"])("ignores late bootstrap %s after unmount", async (outcome) => {
  const { pending, open, fail, unmount } = await mountBootstrap();
  await unmount();
  await act(async () => {
    if (outcome === "failure") {
      pending.reject(Error("Late failure"));
    } else {
      pending.resolve({ id: "late", project: sample() });
    }
  });
  expect(open).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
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

it("commits the updated editor state before acknowledging a write to the next MCP reader", async () => {
  const onEditorCall = vi.fn((_handle: (message: unknown) => void) => () => {});
  const responses: Array<object> = [];
  const invoke = vi.fn(async (_action: string, { value }: { value: object }) => {
    responses.push(value);
    if (responses.length === 1) {
      // Request state synchronously at the boundary, without a timer or extra render.
      onEditorCall.mock.calls[0][0](read);
    }
  });
  vi.stubGlobal("desktop", { onEditorCall, invoke });
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  function Host() {
    const [revision, setRevision] = useState(first);
    const { afterCommit } = useEditorMcpBridge({
      session,
      revision,
      busy: false,
      read: () => ({}),
      dispatch(_call, _request, respond) {
        setRevision(second);
        void afterCommit().then(() => respond({ status: "applied" }));
      },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Host />));
    await act(async () => {
      onEditorCall.mock.calls[0][0]({ ...write, revision: first });
    });
    expect(responses).toEqual([{ status: "applied" }, { revision: second }]);
  } finally {
    await act(async () => root.unmount());
  }
});
