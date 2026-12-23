import { createActor, SimulatedClock, waitFor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { DesktopCommands } from "./desktop-ipc";
import type { ExportResolution } from "./model";
import { sample } from "./sample";
import { runVideoExport, videoExport } from "./video-export";

type Report = DesktopCommands["export"]["result"];

function fixture() {
  const clock = new SimulatedClock();
  const actor = createActor(videoExport, { clock }).start();
  onTestFinished(() => {
    actor.stop();
  });
  const report = {
    version: "v001",
    filename: "Demo.mp4",
    created: new Date().toISOString(),
    checks: [],
    beats: [],
    project: sample(),
  };
  const render = vi.fn<() => Promise<Report>>().mockResolvedValue(report);
  const save = vi.fn(async (resolution: ExportResolution) => resolution);
  const fail = vi.fn();
  const refresh = vi.fn();
  const start = (preference?: ExportResolution) =>
    runVideoExport(actor, { render, preference, save, fail, refresh });
  return { actor, clock, report, render, save, fail, refresh, start };
}

it("only accepts format changes while configuring and clears them on exit", () => {
  const { actor } = fixture();
  const fps = { type: "SELECT_FORMAT", change: { fps: 30 } } as const;
  expect(actor.getSnapshot().can(fps)).toBe(false);
  actor.send({ type: "CONFIGURE" });
  actor.send(fps);
  actor.send({ type: "SELECT_FORMAT", change: { resolution: "1440p" } });
  expect(actor.getSnapshot().context.selection).toEqual({ fps: 30, resolution: "1440p" });
  actor.send({ type: "CLOSE" });
  actor.send({ type: "CONFIGURE" });
  expect(actor.getSnapshot().context.selection).toBeUndefined();
  actor.send(fps);
  actor.send({ type: "RESET" });
  expect(actor.getSnapshot().context.selection).toBeUndefined();
});

it("keeps the UI and MCP slot until an opted-in preference succeeds", async () => {
  const { actor, report, render, save, refresh, start } = fixture();
  const rendering = Promise.withResolvers<Report>();
  const writing = Promise.withResolvers<ExportResolution>();
  render.mockReturnValueOnce(rendering.promise);
  save.mockReturnValueOnce(writing.promise);
  actor.send({ type: "CONFIGURE" });
  expect(actor.getSnapshot().matches("configuring")).toBe(true);
  const result = start("1080p");
  expect(actor.getSnapshot().hasTag("busy")).toBe(true);
  await expect(start()).rejects.toThrow("already in progress");
  actor.send({ type: "CLOSE" });
  expect(actor.getSnapshot().matches("rendering")).toBe(true);
  expect(save).not.toHaveBeenCalled();
  rendering.resolve(report);
  await waitFor(actor, (state) => state.matches("remembering"));
  expect(actor.getSnapshot().hasTag("busy")).toBe(true);
  expect(actor.getSnapshot().can({ type: "CONFIGURE" })).toBe(false);
  expect(save).toHaveBeenCalledExactlyOnceWith("1080p");
  await expect(start()).rejects.toThrow("already in progress");
  expect(render).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  writing.resolve("1080p");
  await expect(result).resolves.toEqual({ ...report, remembered: true });
  expect(refresh).toHaveBeenCalledOnce();
  expect(actor.getSnapshot().matches({ available: "exported" })).toBe(true);
});

it("cancels configuration and handles a cancelled location picker without writing or refreshing", async () => {
  const { actor, render, save, refresh, fail, start } = fixture();
  actor.send({ type: "CONFIGURE" });
  actor.send({ type: "CLOSE" });
  expect(render).not.toHaveBeenCalled();
  render.mockResolvedValueOnce(null);
  await expect(start("1440p")).resolves.toBeNull();
  expect(actor.getSnapshot().matches({ available: "idle" })).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(fail).not.toHaveBeenCalled();
});

it("refreshes history after a destination failure and allows retry without a preference", async () => {
  const { actor, report, render, save, fail, refresh, start } = fixture();
  const error = Error("Cannot copy file");
  render.mockRejectedValueOnce(error);
  await expect(start("4K")).rejects.toBe(error);
  expect(actor.getSnapshot().matches({ available: "failed" })).toBe(true);
  expect(fail).toHaveBeenCalledExactlyOnceWith(error.message);
  expect(refresh).toHaveBeenCalledOnce();
  await expect(start()).resolves.toEqual({ ...report, remembered: false });
  expect(save).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("keeps a completed MP4 and reports both caption and default failures", async () => {
  const { actor, report, render, save, fail, refresh, start } = fixture();
  const partial = { ...report, captionError: "Transcription failed." };
  render.mockResolvedValueOnce(partial);
  save.mockRejectedValueOnce(Error("Disk full"));
  await expect(start("1440p")).resolves.toEqual({ ...partial, remembered: false });
  expect(fail).toHaveBeenCalledWith(expect.stringContaining(partial.captionError));
  expect(fail).toHaveBeenCalledWith(expect.stringContaining("default resolution"));
  expect(actor.getSnapshot().matches({ available: "exported" })).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
  await expect(start("1080p")).resolves.toEqual({ ...report, remembered: true });
  expect(fail).toHaveBeenCalledOnce();
});

it("cancels an old success timer on retry and expires the latest success", async () => {
  const { actor, report, render, clock, start } = fixture();
  await start();
  clock.increment(2000);
  const pending = Promise.withResolvers<Report>();
  render.mockReturnValueOnce(pending.promise);
  const retry = start();
  clock.increment(1000);
  expect(actor.getSnapshot().matches("rendering")).toBe(true);
  pending.resolve(report);
  await retry;
  clock.increment(2999);
  expect(actor.getSnapshot().matches({ available: "exported" })).toBe(true);
  clock.increment(1);
  expect(actor.getSnapshot().matches({ available: "idle" })).toBe(true);
  expect(actor.getSnapshot().context.report).toBeUndefined();
});

it.each(["rendering", "remembering"])(
  "discards late results after reset during %s",
  async (phase) => {
    const { actor, report, render, save, refresh, fail, start } = fixture();
    const rendering = Promise.withResolvers<Report>();
    const writing = Promise.withResolvers<ExportResolution>();
    render.mockReturnValueOnce(rendering.promise);
    save.mockReturnValueOnce(writing.promise);
    const previous = start("1440p");
    if (phase === "remembering") {
      rendering.resolve(report);
      await waitFor(actor, (state) => state.matches("remembering"));
    }
    actor.send({ type: "RESET" });
    await expect(previous).resolves.toBeNull();
    const pending = Promise.withResolvers<Report>();
    render.mockReturnValueOnce(pending.promise);
    const current = start();
    if (phase === "rendering") {
      rendering.resolve(report);
    } else {
      writing.reject(Error("Late preference failure"));
    }
    await Promise.resolve();
    expect(actor.getSnapshot().matches("rendering")).toBe(true);
    pending.resolve(null);
    await expect(current).resolves.toBeNull();
    expect(save).toHaveBeenCalledTimes(phase === "remembering" ? 1 : 0);
    expect(refresh).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  },
);
