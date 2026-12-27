// @vitest-environment jsdom
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import ProjectSettings from "./ProjectSettings";
import { SkillDraftReview } from "./ProjectSkills";

it("reviews copied permissions, opts into subdomains per row and revokes all access", async () => {
  const client = createDesktopQueryClient();
  const existing = { host: "example.com", includeSubdomains: false };
  const initial = {
    folder: "/demo",
    globalAssetsDirectory: "/library",
    domains: [existing],
    approved: false,
  };
  client.setQueryData(["projectSettings", "demo"], initial);
  client.setQueryData(["skills", "demo"], []);
  const invoke = vi.fn((action: string, data: { domains?: typeof initial.domains }) =>
    Promise.resolve(
      action === "skills"
        ? []
        : action === "projectSettings"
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
    const folder = el.querySelector("input[readonly]");
    expect(folder?.getAttribute("value")).toBe("/demo");
    expect(folder?.closest('[role="tabpanel"]')).toBeNull();
    expect(el.querySelector("h3")?.textContent).toBe("Agent");
    const appearance = el.querySelector<HTMLSelectElement>("#appearance")!;
    expect(appearance.labels?.[0].textContent).toBe("Appearance");
    expect(appearance.value).toBe("light");
    for (const theme of ["dark", "system", "light"]) {
      await act(async () => {
        appearance.value = theme;
        appearance.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(document.documentElement.dataset.theme).toBe(theme);
      expect(localStorage.getItem("clawcut.appearance")).toBe(theme);
    }
    const tablist = el.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute("aria-label")).toBe("Agent settings");
    expect(el.querySelector("form footer button.soft")?.textContent).toBe("Clear list");
    expect(el.querySelector("form footer button.primary")?.textContent).toBe("Save");
    expect(el.querySelector("form .overflow-y-auto footer")).toBeNull();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("Access is blocked");
    const input = el.querySelector<HTMLInputElement>("#allowed-domain");
    if (!input) {
      throw Error("Missing domain field");
    }
    for (const name of ["localhost", "127.0.0.1", "[::1]"]) {
      await act(async () => {
        input.setRangeText(name, 0, input.value.length);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
      expect(el.textContent).toContain("Enter a public domain");
    }
    await act(async () => {
      input.setRangeText("assets.example.org", 0, input.value.length);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[role="tab"]:nth-of-type(3)');
    expect(el.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe(
      "Skills",
    );
    expect(folder?.closest("[hidden]")).toBeNull();
    const network = Array.from(el.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (tab) => tab.textContent?.trim() === "Network",
    );
    expect(network).toBeDefined();
    await act(async () => network?.click());
    expect(el.querySelector<HTMLInputElement>("#allowed-domain")?.value).toBe("assets.example.org");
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
    expect(el.querySelector('[role="tabpanel"] [role="status"]')?.textContent).toBe(
      "Settings saved.",
    );
    await click('form button.soft[type="button"]');
    await click("button.primary");
    expect(invoke).toHaveBeenLastCalledWith("saveProjectSettings", { id: "demo", domains: [] });
  } finally {
    delete document.documentElement.dataset.theme;
    localStorage.removeItem("clawcut.appearance");
    await act(async () => root.unmount());
    client.clear();
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("edits path prefixes without persisting temporary grants or losing drafts on revoke", async () => {
  notifyManager.setScheduler(queueMicrotask);
  const client = createDesktopQueryClient();
  client.setQueryDefaults([], { staleTime: Infinity });
  const rule = { host: "cdn.example.org", includeSubdomains: false };
  const sessionGrants = [rule, { ...rule, host: "images.example.org", pathPrefix: "/icons" }];
  client.setQueryData(["renderLimits", "demo"], {
    limits: { fileMiB: 64, memoryMiB: 2048 },
    maxMemoryMiB: 8192,
  });
  const initial = {
    folder: "/demo",
    globalAssetsDirectory: "/library",
    approved: true,
    domains: [],
    sessionGrants,
  };
  client.setQueryData(["projectSettings", "demo"], initial);
  client.setQueryData(["skills", "demo"], []);
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ ...initial, sessionGrants: [rule] })
    .mockResolvedValueOnce({ ...initial, sessionGrants: [] })
    .mockResolvedValueOnce({
      ...initial,
      sessionGrants: [],
      domains: [{ ...rule, pathPrefix: "/new" }],
    });
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const fill = (selector: string, value: string) =>
    act(async () => {
      const field = el.querySelector<HTMLInputElement>(selector)!;
      field.setRangeText(value, 0, field.value.length);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const click = (label: string) =>
    act(async () => {
      Array.from(el.querySelectorAll("button"))
        .find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label)!
        .click();
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ProjectSettings id="demo" />
        </QueryClientProvider>,
      ),
    );
    await fill("#allowed-domain", rule.host);
    await fill('input[placeholder="/images"]', "/icons/*");
    expect(el.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(el.querySelector('[role="alert"]')?.textContent).toContain("literal path");
    await fill('input[placeholder="/images"]', "/icons/");
    await click("Add");
    const prefix = '[aria-label="Path prefix for cdn.example.org"]';
    expect(el.querySelector<HTMLInputElement>(prefix)?.value).toBe("/icons");
    await fill(prefix, "/new");
    await click("Revoke images.example.org/icons");
    expect(el.textContent).not.toContain("images.example.org");
    await click("Clear session grants");
    expect(el.textContent).toContain("No temporary access");
    expect(el.querySelector<HTMLInputElement>(prefix)?.value).toBe("/new");
    await click("Save");
    expect(invoke.mock.calls).toEqual([
      ["revokeNetworkGrant", { id: "demo", rule: sessionGrants[1] }],
      ["revokeNetworkGrant", { id: "demo" }],
      ["saveProjectSettings", { id: "demo", domains: [{ ...rule, pathPrefix: "/new" }] }],
    ]);
  } finally {
    notifyManager.setScheduler(defaultScheduler);
    await act(async () => root.unmount());
    client.clear();
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("adds, enables and removes a skill without saving network settings", async () => {
  const client = createDesktopQueryClient();
  client.setQueryDefaults([], { staleTime: Infinity });
  client.setQueryData(["projectSettings", "demo"], {
    folder: "/demo",
    globalAssetsDirectory: "/library",
    domains: [],
    approved: true,
  });
  client.setQueryData(["skills", "demo"], []);
  client.setQueryData(["models", "demo"], []);
  client.setQueryData(["chatgptModels", "demo"], []);
  client.setQueryData(["copilotModels", "demo"], []);
  client.setQueryData(["subscriptionProfile", "demo", "chatgpt"], "none");
  client.setQueryData(["subscriptionProfile", "demo", "copilot"], "none");
  const item = {
    name: "pacing",
    description: "Review pacing",
    instructions: "Check clips",
    manualOnly: false,
    automatic: false,
    approved: true,
  };
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([item])
    .mockResolvedValueOnce([{ ...item, automatic: true }])
    .mockResolvedValueOnce([{ ...item, automatic: true, shared: true }])
    .mockResolvedValueOnce([]);
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const click = async (name: string) => {
    const button = Array.from(
      el.querySelectorAll<HTMLElement>(
        'section[aria-label="Project skills"] button, section[aria-label="Project skills"] input',
      ),
    ).find((node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === name);
    if (!button) {
      throw Error("Missing control " + name);
    }
    await act(async () => {
      button.click();
      await new Promise((resolve) => {
        setTimeout(resolve, 10);
      });
    });
  };
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ProjectSettings id="demo" view="agentSettings" />
        </QueryClientProvider>,
      ),
    );
    expect(el.querySelector("#appearance")).toBeNull();
    const skills = el.querySelector<HTMLButtonElement>(
      '[aria-label="Agent settings"] [role="tab"]:nth-of-type(3)',
    );
    expect(skills?.textContent?.trim()).toBe("Skills");
    await act(async () => skills?.click());
    await click("Add a skill");
    expect(el.querySelector("li summary")).toBeNull();
    await click("Add a skill");
    expect(el.querySelector("li summary")?.textContent).toBe("/pacing");
    await click("Use /pacing automatically");
    expect(
      el.querySelector<HTMLInputElement>('[aria-label="Use /pacing automatically"]')?.checked,
    ).toBe(true);
    await click("Share /pacing over MCP");
    expect(
      el.querySelector<HTMLInputElement>('[aria-label="Share /pacing over MCP"]')?.checked,
    ).toBe(true);
    await click("Remove /pacing");
    expect(el.querySelector("li summary")).toBeNull();
    expect(invoke.mock.calls).toEqual([
      ["updateSkills", { id: "demo", change: { action: "add" } }],
      ["updateSkills", { id: "demo", change: { action: "add" } }],
      [
        "updateSkills",
        { id: "demo", change: { action: "automatic", name: "pacing", enabled: true } },
      ],
      [
        "updateSkills",
        {
          id: "demo",
          change: { action: "share", item: { ...item, automatic: true }, enabled: true },
        },
      ],
      ["updateSkills", { id: "demo", change: { action: "remove", name: "pacing" } }],
    ]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    el.remove();
    vi.unstubAllGlobals();
  }
});

it("shows the entire generated skill and installs it only after approval", async () => {
  const client = createDesktopQueryClient();
  const draft = {
    name: "intro",
    description: "Build an intro",
    instructions: "Use the selected still.\n<em>Ask for the words.</em>",
  };
  const item = { ...draft, approved: true, manualOnly: true, automatic: false };
  client.setQueryData(["skills", "demo"], []);
  const invoke = vi.fn(async (action: string) => (action === "skills" ? [] : [item]));
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SkillDraftReview id="demo" draft={draft} />
        </QueryClientProvider>,
      ),
    );
    el.querySelector("summary")!.click();
    expect(el.textContent).toContain(draft.instructions);
    expect(el.querySelector("em")).toBeNull();
    expect(invoke.mock.calls.every(([action]) => action === "skills")).toBe(true);
    await act(async () => {
      el.querySelector("button")!.click();
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
    });
    expect(invoke).toHaveBeenCalledWith("updateSkills", {
      id: "demo",
      change: { action: "saveDraft", draft },
    });
    expect(client.getQueryData(["skills", "demo"])).toEqual([item]);
    expect(el.textContent).toContain("Saved. Use /intro");
    expect(el.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});

it("lists approved sites together and never offers subdomains on an address", async () => {
  const client = createDesktopQueryClient();
  const settings = {
    folder: "/demo",
    globalAssetsDirectory: "/library",
    approved: true,
    domains: [{ host: "example.org", includeSubdomains: false }],
    sites: ["https://192.168.1.50:3000"],
    temporarySites: ["http://studio.lan:8080"],
  };
  client.setQueryData(["projectSettings", "demo"], settings);
  client.setQueryData(["skills", "demo"], []);
  const invoke = vi.fn(async (action: string) => (action === "skills" ? [] : settings));
  vi.stubGlobal("desktop", { invoke });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ProjectSettings id="demo" />
        </QueryClientProvider>,
      ),
    );
    const sites = el.querySelector("form")!;
    expect(sites.textContent).toContain("192.168.1.50:3000");
    expect(sites.textContent).not.toContain("https://");
    expect(sites.textContent).toContain("http://studio.lan:8080");
    expect(sites.textContent).toContain("Active session grants");
    expect(sites.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
    expect(sites.querySelector('[aria-label="Include subdomains of example.org"]')).toBeTruthy();
    await act(async () =>
      sites
        .querySelector<HTMLButtonElement>('[aria-label="Revoke http://studio.lan:8080"]')!
        .click(),
    );
    expect(invoke).toHaveBeenCalledWith("revokeSite", {
      id: "demo",
      origin: "http://studio.lan:8080",
    });
  } finally {
    await act(async () => root.unmount());
    el.remove();
    vi.unstubAllGlobals();
  }
});
