// @vitest-environment jsdom
import { setTimeout as delay } from "node:timers/promises";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { createDesktopQueryClient } from "./desktop-query";
import { sample } from "./sample";
import { Transcript, useTranscript } from "./Transcript";

it("follows the live project, opens timed speech and unsubscribes on switch and unmount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const release = vi.fn();
  const onTranscript = vi.fn((_cb: (message: unknown) => void) => release);
  const invoke = vi.fn(async (action: string, _args: unknown) =>
    action === "transcriptPage"
      ? {
          phrases: [
            {
              assetId: "take",
              clipId: "clip",
              text: "First take",
              start: 60,
              end: 80,
              matchStart: 70,
            },
          ],
        }
      : undefined,
  );
  vi.stubGlobal("desktop", { onTranscript, invoke });
  const project = sample(),
    client = createDesktopQueryClient();
  const jump = vi.fn();
  const manageAccess = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  const status = {
    status: "complete",
    version: 2,
    revision: "cut",
    done: 90,
    total: 90,
    sources: 1,
    ready: 1,
    local: false,
    shared: false,
    paused: false,
  };
  function Host({ id, busy }: { id: string; busy: boolean }) {
    const speech = useTranscript(id, "cut", project, busy);
    return (
      <Transcript
        id={id}
        revision="cut"
        project={project}
        speech={speech}
        jump={jump}
        manageAccess={manageAccess}
      />
    );
  }
  const show = (id: string, busy = false) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Host id={id} busy={busy} />
        </QueryClientProvider>,
      ),
    );
  try {
    await show("one");
    const receive = onTranscript.mock.calls[0][0];
    receive({ id: "other", status });
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => {
      receive({ id: "one", status });
      await delay(0);
    });
    await act(async () => {
      await delay(0);
    });
    const phrase = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent.includes("First take"),
    );
    expect(phrase?.querySelector("kbd")?.textContent).toBe("00:00:02:10");
    expect(phrase?.querySelector("span")?.textContent).toBe("First take");
    phrase?.click();
    expect(jump).toHaveBeenCalledWith(70);
    expect(container.textContent).toContain("Local MCP clients · Blocked");
    await act(async () => {
      receive({ id: "one", status: { ...status, shared: true } });
      await delay(0);
    });
    expect(container.textContent).toContain("Local MCP clients · Allowed");
    expect(container.textContent).toContain("Local Ollama agent · Blocked");
    Array.from(container.querySelectorAll("button"))
      .find((b) => b.textContent === "Manage access")
      ?.click();
    expect(manageAccess).toHaveBeenCalledOnce();
    await show("one", true);
    expect(invoke).toHaveBeenCalledWith("transcriptControl", {
      id: "one",
      event: { type: "SYNC", project, revision: "cut", busy: true },
    });
    await show("two");
    expect(release).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("First take");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
  expect(release).toHaveBeenCalledTimes(2);
});
