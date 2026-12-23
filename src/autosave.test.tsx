// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createDesktopQueryClient } from "./desktop-query";
import { settingsQuery } from "./settings-query";
import { Editor } from "./Editor";
import { sample } from "./sample";
import type { Project } from "./model";

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function workspace(autosave = true, changed = false) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const original = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const save = vi.fn<(project: Project) => Promise<void>>().mockResolvedValue(undefined);
  const dirty = vi.fn();
  const beforeNew = vi.fn(() => "discard");
  const pickNew = vi.fn(() => null);
  const importMedia = vi.fn<() => Promise<Project["assets"]>>().mockResolvedValue([]);
  const readSettings = vi.fn();
  const preference = vi.fn((enabled: boolean) => enabled);
  let dispatch!: (action: string) => void;
  vi.stubGlobal("desktop", {
    listen(fn: typeof dispatch) {
      dispatch = fn;
      return () => {};
    },
    async invoke(action: string, data: { project: Project; value: boolean; enabled: boolean }) {
      switch (action) {
        case "bootstrap":
        case "open":
          return { id: action, project: sample() };
        case "beforeNewProject":
          return beforeNew();
        case "new":
          return pickNew();
        case "import":
          return importMedia();
        case "settings":
          readSettings();
          return {
            exportResolution: "4K",
            autosave,
            projectsDirectory: "/demo",
            globalAssetsDirectory: "/demo/global-assets",
            logging: { level: "info", overridden: false },
          };
        case "chooseGlobalAssetsDirectory":
          return "/shared";
        case "setAutosave":
          autosave = preference(data.enabled);
          return autosave;
        case "save":
          return save(data.project);
        case "dirty":
          dirty(data.value);
          return;
        case "changed":
          return changed;
        case "agentStatus":
          return "ready";
        default:
          return [];
      }
    },
  });
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  const client = createDesktopQueryClient();
  cleanup = async () => {
    await act(async () => root.unmount());
    HTMLDialogElement.prototype.showModal = original;
    client.clear();
    el.remove();
  };
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Editor />
      </QueryClientProvider>,
    );
  });
  await advance(10);
  const click = (selector: string) =>
    act(async () => el.querySelector<HTMLElement>(selector)!.click());
  const command = (action: string) => act(async () => dispatch(action));
  const edit = () => click(".ratio");
  return {
    el,
    save,
    preference,
    dirty,
    click,
    command,
    edit,
    readSettings,
    client,
    beforeNew,
    pickNew,
    importMedia,
  };
}

let cleanup: () => Promise<void>;
afterEach(async () => {
  await cleanup?.();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares device settings across consumers, changes and project switches", async () => {
  const { readSettings, client, command, click } = await workspace();
  await command("settings");
  await click('[aria-label="Choose global assets folder"]');
  await advance(5);
  await click('dialog[aria-label="Global settings"] input[type="checkbox"]');
  await advance(5);
  expect(client.getQueryData(settingsQuery.queryKey)).toMatchObject({
    autosave: false,
    exportResolution: "4K",
    globalAssetsDirectory: "/shared",
    projectsDirectory: "/demo",
  });
  await click('dialog[aria-label="Global settings"] button[aria-label="Close"]');
  await command("open");
  await advance(5);
  await command("settings");
  expect(readSettings).toHaveBeenCalledTimes(1);
});

it("debounces committed edits without saving or postponing for playhead changes", async () => {
  const { el, save, dirty, command, edit } = await workspace();
  await command("forward");
  await advance(3000);
  expect(save).not.toHaveBeenCalled();
  await edit();
  await advance(1500);
  await edit();
  await advance(1500);
  await command("forward");
  await advance(499);
  expect(save).not.toHaveBeenCalled();
  await advance(1);
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0][0].portrait).toBe(false);
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(el.querySelector(".saved")?.textContent).toContain("Saved");
  await command("undo");
  await advance(2100);
  expect(save.mock.calls[1][0].portrait).toBe(true);
});

it("shows and switches the global library in device settings without editing the cut", async () => {
  const { el, save, click, command } = await workspace();
  await command("settings");
  const modal = el.querySelector('dialog[aria-label="Global settings"]')!;
  expect(modal.textContent).toContain("every project on this device");
  expect(modal.querySelector<HTMLSelectElement>("#appearance")?.value).toBe("light");
  expect(modal.textContent).not.toContain("Current project");
  expect(modal.textContent).not.toContain("Project settings");
  const folder = el.querySelector<HTMLTextAreaElement>('[aria-label="Global assets folder"]')!;
  expect(el.querySelectorAll(".folder-setting textarea[readonly]")).toHaveLength(2);
  expect(el.querySelector<HTMLTextAreaElement>('[aria-label="Projects folder"]')?.value).toBe(
    "/demo",
  );
  expect(folder.value).toBe("/demo/global-assets");
  await click('[aria-label="Choose global assets folder"]');
  await advance(1);
  expect(folder.value).toBe("/shared");
  await advance(3000);
  expect(save).not.toHaveBeenCalled();
});

it("cancels a pending save when disabled and resumes with the current edit when enabled", async () => {
  const { el, save, preference, click, command, edit } = await workspace();
  await edit();
  await command("settings");
  const selector = 'dialog[aria-label="Global settings"] input[type="checkbox"]';
  expect(el.querySelector<HTMLInputElement>(selector)?.checked).toBe(true);
  await click(selector);
  await advance(3000);
  expect(preference).toHaveBeenLastCalledWith(false);
  expect(save).not.toHaveBeenCalled();
  await click(selector);
  await advance(10);
  await advance(2100);
  expect(preference).toHaveBeenLastCalledWith(true);
  expect(save).toHaveBeenCalledOnce();
});

it("honors a saved opt-out and keeps manual Save available", async () => {
  const { save, command, edit } = await workspace(false);
  await edit();
  await advance(5000);
  expect(save).not.toHaveBeenCalled();
  await command("save");
  expect(save).toHaveBeenCalledOnce();
});

it("saves immediately on request and cancels the scheduled write", async () => {
  const { save, command, edit } = await workspace();
  await edit();
  await command("save");
  expect(save).toHaveBeenCalledOnce();
  await advance(3000);
  expect(save).toHaveBeenCalledOnce();
});

it("automatically saves edits made while the previous write was in progress", async () => {
  const { save, dirty, edit } = await workspace();
  const write = Promise.withResolvers<void>();
  save.mockReturnValueOnce(write.promise);
  await edit();
  await advance(2100);
  await edit();
  await advance(3000);
  expect(save).toHaveBeenCalledOnce();
  await act(async () => write.resolve());
  await advance(10);
  expect(dirty).toHaveBeenLastCalledWith(true);
  await advance(2100);
  expect(save.mock.calls.map(([project]) => project.portrait)).toEqual([true, false]);
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("keeps undo dirty during a write and serializes a manual save of the newer cut", async () => {
  const { save, command, dirty, edit } = await workspace();
  const write = Promise.withResolvers<void>();
  save.mockReturnValueOnce(write.promise);
  await edit();
  await advance(2100);
  await command("undo");
  expect(dirty).toHaveBeenLastCalledWith(true);
  await command("save");
  expect(save).toHaveBeenCalledOnce();
  await act(async () => write.resolve());
  await advance(3000);
  expect(save.mock.calls.map(([project]) => project.portrait)).toEqual([true, false]);
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("leaves failed saves dirty without looping and lets manual Save retry", async () => {
  const { el, dirty, save, command, edit } = await workspace();
  save.mockRejectedValueOnce(Error("Disk full"));
  await edit();
  await advance(2100);
  await advance(5000);
  expect(save).toHaveBeenCalledOnce();
  expect(el.textContent).toContain("Autosave failed. Disk full");
  expect(dirty).toHaveBeenLastCalledWith(true);
  await command("save");
  await advance(10);
  expect(dirty).toHaveBeenLastCalledWith(false);
});

it("cancels pending writes when discarding changes to open another project", async () => {
  const { save, command, edit } = await workspace();
  vi.stubGlobal("confirm", () => true);
  await edit();
  await command("open");
  await advance(3000);
  expect(save).not.toHaveBeenCalled();
});

it("pauses autosave when an external edit is detected", async () => {
  const { save, edit } = await workspace(true, true);
  await edit();
  await advance(3000);
  expect(save).not.toHaveBeenCalled();
});

it("only retries a failed snapshot when re-enabled or edited", async () => {
  const { save, command, edit, click } = await workspace();
  save.mockRejectedValueOnce(Error("Disk full"));
  await edit();
  await advance(2100);
  await command("forward");
  await advance(2500);
  expect(save).toHaveBeenCalledOnce();
  await command("settings");
  const toggle = 'dialog[aria-label="Global settings"] input[type="checkbox"]';
  await click(toggle);
  await advance(10);
  await click(toggle);
  await advance(2100);
  expect(save).toHaveBeenCalledTimes(2);
});

it("keeps unsaved edits when the New picker is cancelled after choosing Discard", async () => {
  const { command, edit, dirty, save, beforeNew, pickNew } = await workspace(false);
  await edit();
  await command("new");
  expect(beforeNew).toHaveBeenCalledOnce();
  expect(pickNew).toHaveBeenCalledOnce();
  expect(dirty).toHaveBeenLastCalledWith(true);
  await command("save");
  expect(save.mock.calls[0][0].portrait).toBe(true);
});

it("waits for a pending write before New and skips the prompt if it saved this cut", async () => {
  const { command, edit, save, beforeNew, pickNew } = await workspace();
  const write = Promise.withResolvers<void>();
  save.mockReturnValueOnce(write.promise);
  await edit();
  await advance(2100);
  await command("new");
  expect(pickNew).not.toHaveBeenCalled();
  await act(async () => write.resolve());
  expect(beforeNew).not.toHaveBeenCalled();
  expect(pickNew).toHaveBeenCalledOnce();
});

it("ignores competing file commands during import and releases the slot on cancellation", async () => {
  const { command, importMedia, pickNew } = await workspace(false);
  const picker = Promise.withResolvers<Project["assets"]>();
  importMedia.mockReturnValueOnce(picker.promise);
  await command("import");
  await command("new");
  expect(pickNew).not.toHaveBeenCalled();
  await act(async () => picker.resolve([]));
  await command("new");
  expect(pickNew).toHaveBeenCalledOnce();
});
