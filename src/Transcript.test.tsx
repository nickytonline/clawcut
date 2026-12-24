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
          next: 40,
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
      : action === "transcriptAccess" || action === "setTranscriptAccess"
        ? {
            defaults: { local: false, shared: false },
            overrides: action === "setTranscriptAccess" ? { shared: true } : {},
          }
        : undefined,
  );
  vi.stubGlobal("desktop", { onTranscript, invoke });
  const project = sample(),
    client = createDesktopQueryClient();
  const jump = vi.fn();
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
  function Host({ id, busy, revision }: { id: string; busy: boolean; revision: string }) {
    const speech = useTranscript(id, revision, project, busy);
    return <Transcript id={id} revision={revision} project={project} speech={speech} jump={jump} />;
  }
  const show = (id: string, busy = false, revision = "cut") =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Host id={id} busy={busy} revision={revision} />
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
    expect(container.textContent).toContain("ChatGPT plan · Blocked");
    expect(container.textContent).toContain("OpenAI API · Blocked");
    const clients = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Local MCP clients"]',
    )!;
    await act(async () => {
      clients.value = "allow";
      clients.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(0);
    });
    expect(invoke).toHaveBeenCalledWith("setTranscriptAccess", {
      scope: "project",
      id: "one",
      recipient: "shared",
      allow: true,
    });
    await act(async () => {
      receive({ id: "one", status: { ...status, shared: true, chatgpt: true } });
      await delay(0);
    });
    expect(container.textContent).toContain("Local MCP clients · Allowed");
    expect(container.textContent).toContain("ChatGPT plan · Allowed");
    expect(container.textContent).toContain("OpenAI API · Blocked");
    expect(container.textContent).toContain("Local Ollama agent · Blocked");
    expect(clients.value).toBe("allow");
    expect(container.contains(phrase!)).toBe(true);
    await show("one", true);
    expect(invoke).toHaveBeenCalledWith("transcriptControl", {
      id: "one",
      event: { type: "SYNC", project, revision: "cut", busy: true },
    });
    const lastPage = () =>
      invoke.mock.calls.findLast(([action]) => action === "transcriptPage")?.[1];
    for (const revision of ["cut", "edited"]) {
      const next = Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent.includes("Next phrases"),
      );
      await act(async () => next!.click());
      expect(lastPage()).toMatchObject({ query: { offset: 40 } });
      await show("one", false, revision);
      await act(async () => {
        receive({ id: "one", status: { ...status, revision, version: 3 } });
        await delay(10);
      });
      expect(lastPage()).toMatchObject({ revision, query: { offset: 0 } });
      await act(async () => {
        await delay(10);
      });
    }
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
