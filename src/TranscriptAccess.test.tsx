// @vitest-environment jsdom
import { setTimeout as delay } from "node:timers/promises";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vite-plus/test";
import { createDesktopQueryClient } from "./desktop-query";
import { TranscriptAccess } from "./TranscriptAccess";
import type { DesktopCommands } from "./desktop-ipc";

const wait = () =>
  act(async () => {
    await delay(10);
  });

it("shows independent defaults, applies project choices and restores inheritance", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const defaults = { local: true, shared: false, chatgpt: false, openai: false, copilot: false };
  let override: boolean | null = null;
  const invoke = vi.fn(
    async (action: string, value: DesktopCommands["setTranscriptAccess"]["input"]) => {
      if (action === "setTranscriptAccess") {
        if (value.scope === "global") {
          defaults[value.recipient] = value.allow;
        } else {
          override = value.allow;
        }
      }
      return {
        defaults: { ...defaults },
        overrides: override === null ? {} : { shared: override },
      };
    },
  );
  vi.stubGlobal("desktop", { invoke });
  const el = document.createElement("div");
  const root = createRoot(el);
  const client = createDesktopQueryClient();
  async function show(id?: string) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <TranscriptAccess id={id} />
        </QueryClientProvider>,
      ),
    );
    await wait();
  }
  const clients = () =>
    el.querySelector<HTMLSelectElement>('select[aria-label="Local MCP clients"]')!;
  async function choose(value: string) {
    await act(async () => {
      clients().value = value;
      clients().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await wait();
    expect(clients().value).toBe(value);
  }
  try {
    await show();
    const controls = el.querySelectorAll("select");
    expect(Array.from(el.querySelectorAll("legend"), (e) => e.textContent)).toEqual([
      "Local access",
      "Remote providers",
    ]);
    expect([...controls].map((control) => control.value)).toEqual([
      "allow",
      "block",
      "block",
      "block",
      "block",
    ]);
    expect(controls[4].getAttribute("aria-label")).toBe("GitHub Copilot");
    for (const control of controls) {
      expect([...control.options].map((option) => option.text)).toEqual(["Allow", "Block"]);
    }
    await choose("allow");
    expect(invoke).toHaveBeenCalledWith("setTranscriptAccess", {
      scope: "global",
      recipient: "shared",
      allow: true,
    });
    expect(controls[0].value).toBe("allow");
    await show("demo");
    expect(clients().selectedOptions[0].textContent).toBe("Use global default (Allow)");
    for (const [value, allow] of [
      ["block", false],
      ["allow", true],
      ["inherit", null],
    ] as const) {
      await choose(value);
      expect(invoke).toHaveBeenLastCalledWith("setTranscriptAccess", {
        id: "demo",
        scope: "project",
        recipient: "shared",
        allow,
      });
    }
    expect(clients().selectedOptions[0].textContent).toBe("Use global default (Allow)");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
