// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { createDesktopQueryClient } from "./desktop-query";
import { sample } from "./sample";
import { useVideoExport } from "./video-export";

it.each(["switch", "unmount"])(
  "releases an MCP export on %s and ignores late IPC",
  async (action) => {
    const project = sample();
    const render = Promise.withResolvers<unknown>();
    const invoke = vi.fn(async (name: string) => (name === "export" ? render.promise : []));
    vi.stubGlobal("desktop", { invoke });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const fail = vi.fn();
    const reset = vi.fn();
    const client = createDesktopQueryClient();
    const element = document.createElement("div");
    const root = createRoot(element);
    const mcp = { request: "request", revision: "revision" };
    const reply = vi.fn();
    function Host({ id }: { id: string }) {
      const { startExport, exporting } = useVideoExport(id, project, fail, reset);
      return (
        <button
          type="button"
          disabled={exporting}
          onClick={() => {
            void startExport({
              mcp,
              options: { resolution: "1080p", formats: [], source: "audio" },
              remember: true,
            })
              .then(reply)
              .catch(fail);
          }}
        >
          Export
        </button>
      );
    }

    const show = (id?: string) =>
      act(async () =>
        root.render(
          <QueryClientProvider client={client}>{id && <Host id={id} />}</QueryClientProvider>,
        ),
      );
    try {
      await show("first");
      const button = element.querySelector("button")!;
      await act(async () => button.click());
      expect(button.disabled).toBe(true);
      expect(invoke).toHaveBeenCalledWith(
        "export",
        expect.objectContaining({ id: "first", project, mcp }),
      );
      await show(action === "switch" ? "second" : undefined);
      expect(reply).toHaveBeenCalledExactlyOnceWith(null);
      if (action === "switch") {
        expect(button.disabled).toBe(false);
      }
      await act(async () =>
        render.resolve({
          version: "v001",
          created: new Date().toISOString(),
          checks: [],
          beats: [],
          project,
        }),
      );
      expect(invoke).not.toHaveBeenCalledWith("setExportResolution", expect.anything());
      expect(fail).not.toHaveBeenCalled();
      expect(reset).not.toHaveBeenCalled();
      expect(reply).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      client.clear();
      vi.unstubAllGlobals();
    }
  },
);
