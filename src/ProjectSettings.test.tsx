// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import ProjectSettings from "./ProjectSettings";

it("reviews copied permissions, opts into subdomains per row and revokes all access", async () => {
  const client = new QueryClient();
  const existing = { host: "example.com", includeSubdomains: false };
  const initial = { folder: "/demo", domains: [existing], approved: false };
  client.setQueryData(["projectSettings", "demo"], initial);
  const invoke = vi.fn((action: string, data: { domains?: typeof initial.domains }) =>
    Promise.resolve(
      action === "projectSettings"
        ? initial
        : { ...initial, approved: true, domains: data.domains },
    ),
  );
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = (selector: string) =>
    act(async () => {
      const button = el.querySelector<HTMLElement>(selector);
      if (!button) {
        throw Error("Missing control " + selector);
      }
      button.click();
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ProjectSettings id="demo" />
        </QueryClientProvider>,
      ),
    );
    expect(el.querySelector("input[readonly]")?.getAttribute("value")).toBe("/demo");
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Access is blocked");
    const input = el.querySelector<HTMLInputElement>("#allowed-domain");
    if (!input) {
      throw Error("Missing domain field");
    }
    await act(async () => {
      input.setRangeText("assets.example.org");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('button[type="submit"]');
    const boxes = el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(Array.from(boxes, (box) => box.checked)).toEqual([false, false]);
    await click('[aria-label="Include subdomains of example.com"]');
    expect(el.querySelector("button.primary")?.textContent).toBe("Save");
    await click("button.primary");
    expect(invoke).toHaveBeenCalledWith("saveProjectSettings", {
      id: "demo",
      domains: [
        { ...existing, includeSubdomains: true },
        { host: "assets.example.org", includeSubdomains: false },
      ],
    });
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Settings saved.");
    await click('button.soft[type="button"]');
    await click("button.primary");
    expect(invoke).toHaveBeenLastCalledWith("saveProjectSettings", { id: "demo", domains: [] });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    el.remove();
    vi.unstubAllGlobals();
  }
});
