import { createActor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { DesktopCommands } from "./desktop-ipc";
import type { Project } from "./model";
import { pendingSave, projectSave, saveProject } from "./project-save";
import { sample } from "./sample";

function fixture() {
  vi.useFakeTimers();
  const saved = sample();
  const first = { ...saved, name: "First" };
  const second = { ...saved, name: "Second" };
  const write = vi
    .fn<(input: DesktopCommands["save"]["input"]) => Promise<void>>()
    .mockResolvedValue(undefined);
  const fail = vi.fn();
  const id = "original";
  const actor = createActor(projectSave, { input: { id, saved, write, fail } }).start();
  onTestFinished(() => {
    actor.stop();
    vi.useRealTimers();
  });
  function sync(project: Project, paused = false) {
    actor.send({ type: "SYNC", project, id, enabled: true, paused });
  }
  const save = (project: Project) => saveProject(actor, { id, project });
  return { actor, id, saved, first, second, sync, save, write, fail };
}

it("serializes edits through the active write and debounces only the latest snapshot", async () => {
  const { actor, id, saved, first, second, sync, save, write } = fixture();
  const disk = Promise.withResolvers<void>();
  write.mockReturnValueOnce(disk.promise);
  sync(first);
  await vi.advanceTimersByTimeAsync(2000);
  const writing = pendingSave(actor);
  sync(saved);
  sync(second);
  await expect(save(second)).rejects.toThrow("already in progress");
  await vi.advanceTimersByTimeAsync(5000);
  expect(write).toHaveBeenCalledExactlyOnceWith({ id, project: first });
  expect(actor.getSnapshot().context.saved).toBe(saved);
  disk.resolve();
  await expect(writing).resolves.toBe(first);
  expect(actor.getSnapshot().context.saved).toBe(first);
  expect(pendingSave(actor)).toBeNull();
  await vi.advanceTimersByTimeAsync(1999);
  expect(write).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(write).toHaveBeenLastCalledWith({ id, project: second });
  expect(actor.getSnapshot().context.saved).toBe(second);
});

it("replaces a scheduled edit with an immediate save of a newly committed asset move", async () => {
  const { actor, id, first, second, sync, save, write } = fixture();
  sync(first);
  await vi.advanceTimersByTimeAsync(1999);
  await expect(save(second)).resolves.toBe(second);
  await vi.advanceTimersByTimeAsync(5000);
  expect(write).toHaveBeenCalledExactlyOnceWith({ id, project: second });
  expect(actor.getSnapshot().context.saved).toBe(second);
});

it("blocks automatic retries of a failed manual write until another edit or explicit retry", async () => {
  const { actor, saved, first, sync, save, write, fail } = fixture();
  sync(first);
  write.mockRejectedValueOnce(Error("Disk full"));
  await expect(save(first)).rejects.toThrow("Disk full");
  expect(actor.getSnapshot().matches("failed")).toBe(true);
  expect(actor.getSnapshot().context.saved).toBe(saved);
  sync(first, true);
  sync(first);
  await vi.advanceTimersByTimeAsync(5000);
  expect(write).toHaveBeenCalledOnce();
  expect(fail).not.toHaveBeenCalled();
  await expect(save(first)).resolves.toBe(first);
  expect(actor.getSnapshot().context.saved).toBe(first);
  expect(actor.getSnapshot().matches("idle")).toBe(true);
});

it("returns the previous disk snapshot on autosave failure and still saves newer edits", async () => {
  const { actor, saved, first, second, sync, write, fail } = fixture();
  const disk = Promise.withResolvers<void>();
  write.mockReturnValueOnce(disk.promise);
  sync(first);
  await vi.advanceTimersByTimeAsync(2000);
  const writing = pendingSave(actor);
  sync(second);
  disk.reject(Error("Disk full"));
  await expect(writing).resolves.toBe(saved);
  expect(fail).toHaveBeenCalledExactlyOnceWith("Autosave failed. Disk full");
  await vi.advanceTimersByTimeAsync(2000);
  expect(write).toHaveBeenCalledTimes(2);
  expect(actor.getSnapshot().context.saved).toBe(second);
});

it.each(["success", "failure"])(
  "ignores a late autosave %s after opening another folder and starting its own write",
  async (outcome) => {
    const { actor, first, second, sync, save, write, fail } = fixture();
    const old = Promise.withResolvers<void>();
    const current = Promise.withResolvers<void>();
    write.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    sync(first);
    await vi.advanceTimersByTimeAsync(2000);
    const opened = sample();
    actor.send({ type: "RESET", id: "next", project: opened });
    sync(first);
    await expect(save(first)).rejects.toThrow("project changed");
    actor.send({ type: "SYNC", id: "next", project: second, enabled: true, paused: false });
    const saving = saveProject(actor, { id: "next", project: second });
    if (outcome === "success") {
      old.resolve();
    } else {
      old.reject(Error("Previous folder"));
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(fail).not.toHaveBeenCalled();
    expect(actor.getSnapshot().context.saved).toBe(opened);
    expect(actor.getSnapshot().matches("writing")).toBe(true);
    expect(write).toHaveBeenLastCalledWith({ id: "next", project: second });
    current.resolve();
    await expect(saving).resolves.toBe(second);
    expect(actor.getSnapshot().context.saved).toBe(second);
  },
);

it("cancels a manual save on reload and ignores its late completion", async () => {
  const { actor, id, saved, first, second, save, write, fail } = fixture();
  const disk = Promise.withResolvers<void>();
  write.mockReturnValueOnce(disk.promise);
  const saving = save(first);
  const previous = pendingSave(actor);
  actor.send({ type: "RESET", id, project: second });
  await expect(saving).rejects.toThrow("cancelled");
  await expect(previous).resolves.toBe(saved);
  disk.resolve();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fail).not.toHaveBeenCalled();
  expect(actor.getSnapshot().context.saved).toBe(second);
  expect(pendingSave(actor)).toBeNull();
});
