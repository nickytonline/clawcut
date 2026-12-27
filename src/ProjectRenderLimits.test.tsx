// @vitest-environment jsdom
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { createDesktopQueryClient } from "./desktop-query";
import { ProjectRenderLimits } from "./ProjectRenderLimits";
import { renderDefaults } from "./render-limits";

it("validates file presets and custom sizes, retries saving, and restores project defaults", async () => {
  notifyManager.setScheduler(queueMicrotask);
  const client = createDesktopQueryClient();
  client.setQueryDefaults([], { staleTime: Infinity });
  const initial = { limits: renderDefaults, maxMemoryMiB: 8192 };
  client.setQueryData(["renderLimits", "demo"], initial);
  const limits = { fileMiB: 384, memoryMiB: 4096 };
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(Error("busy"))
    .mockResolvedValueOnce({ ...initial, limits, reducedFileMiB: 64 })
    .mockResolvedValueOnce(initial);
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const button = (label: string) =>
    Array.from(el.querySelectorAll("button")).find((node) =>
      node.textContent.trim().startsWith(label),
    )!;
  const click = (label: string) => act(async () => button(label).click());
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ProjectRenderLimits id="demo" />
        </QueryClientProvider>,
      ),
    );
    await click("Render limits");
    const file = el.querySelector<HTMLInputElement>("#render-file")!;
    const custom = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          file,
          value,
        );
        file.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const memory = el.querySelector<HTMLSelectElement>("#render-memory")!;
    expect(file.value).toBe("64");
    await click("512 MiB");
    expect(file.value).toBe("512");
    await custom("3072");
    expect(button("Save limits").disabled).toBe(true);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("2048 MiB");
    await custom("384");
    await act(async () => {
      memory.value = "4096";
      memory.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("Save limits");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Couldn’t save");
    await click("Save limits");
    expect(invoke).toHaveBeenLastCalledWith("setRenderLimits", { id: "demo", limits });
    expect(button("Render limits").textContent).toContain("384 MiB per file · 4 GiB memory");
    expect(el.textContent).toContain("limited the last render to 64 MiB per file");
    await click("Restore defaults");
    expect(invoke).toHaveBeenLastCalledWith("setRenderLimits", { id: "demo", limits: null });
    expect(file.value).toBe("64");
    expect(memory.value).toBe("2048");
    expect(el.textContent).not.toContain("limited the last render");
  } finally {
    await act(async () => root.unmount());
    notifyManager.setScheduler(defaultScheduler);
    client.clear();
    el.remove();
    vi.unstubAllGlobals();
  }
});
