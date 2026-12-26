// @vitest-environment jsdom
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { AgentModels } from "./AgentModels";
import { createDesktopQueryClient } from "./desktop-query";
import { subscriptions } from "./subscription-sign-in";

it.each(Object.values(subscriptions))(
  "keeps $name sign-out available after failed discovery and reopening settings",
  async (plan) => {
    const client = createDesktopQueryClient();
    const model = "gpt-5.5";
    let models = [model];
    let saved = true;
    const invoke = vi.fn(async (action: string, data: { provider?: string }) => {
      switch (action) {
        case "subscriptionProfile":
          return data.provider === plan.key && saved ? "saved" : "none";
        case plan.models:
          return models;
        case plan.connect:
          models = [];
          return 100;
        case plan.status:
          return "failed";
        case plan.signOut:
          saved = false;
          return true;
        default:
          return [];
      }
    });
    vi.stubGlobal("desktop", { invoke });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    notifyManager.setScheduler(queueMicrotask);
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const open = () =>
      act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <AgentModels id="project" choice={"@" + plan.key + "/" + model} />
          </QueryClientProvider>,
        );
      });
    const panel = () => el.querySelector('[aria-label="' + plan.name + ' subscription"]')!;
    const button = (label: string) =>
      Array.from(panel().querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
    try {
      await open();
      expect(button(model)).toBeDefined();
      await act(async () => button("Check connection")!.click());
      expect(button(model)).toBeUndefined();
      expect(button("Sign out")?.disabled).toBe(false);
      expect(panel().textContent).toContain("Check connection");

      await act(async () => root.render(null));
      await open();
      expect(panel().textContent).not.toContain("not signed in");
      expect(panel().textContent).toContain("No models");
      await act(async () => button("Sign out")!.click());
      expect(invoke).toHaveBeenCalledWith(plan.signOut, { id: "project" });
      expect(button("Sign out")).toBeUndefined();
      expect(panel().textContent).toContain("Signed out");

      // Old model data cannot turn a removed sign-in back into a saved one.
      await act(async () => root.render(null));
      models = [model];
      await open();
      expect(button(model)).toBeUndefined();
      expect(button("Sign out")).toBeUndefined();
      expect(button("Connect to " + plan.name)?.disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
      el.remove();
      client.clear();
      notifyManager.setScheduler(defaultScheduler);
      vi.unstubAllGlobals();
    }
  },
);
