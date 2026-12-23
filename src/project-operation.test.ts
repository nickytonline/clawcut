import { createActor, waitFor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { FileOperation } from "./file-operation";
import type { Project } from "./model";
import { projectOperation } from "./project-operation";
import { sample } from "./sample";

function fixture(bootstrap?: () => Promise<{ project: Project; id: string } | null>) {
  const project = sample();
  const result = { id: "next", project: sample() };
  const input = {
    project,
    saved: sample(),
    writing: null,
    id: "original",
    exporting: false,
    isCurrent: vi.fn(() => true),
    confirmNew: vi.fn<FileOperation["confirmNew"]>().mockResolvedValue("save"),
    confirmDiscard: vi.fn(() => true),
    save: vi.fn<FileOperation["save"]>().mockResolvedValue(project),
    onSaved: vi.fn(),
    load: vi.fn<FileOperation["load"]>().mockResolvedValue(result),
    open: vi.fn(),
    importMedia: vi.fn<FileOperation["importMedia"]>().mockResolvedValue([]),
    edit: vi.fn(),
    fail: vi.fn(),
  };
  const actor = createActor(projectOperation, {
    input: bootstrap && {
      load: bootstrap,
      isCurrent: input.isCurrent,
      open: input.open,
      fail: input.fail,
    },
  }).start();
  onTestFinished(() => {
    actor.stop();
  });
  function start(action: FileOperation["action"], options?: Partial<FileOperation>) {
    actor.send({ type: "FILE_COMMAND", input: { ...input, action, ...options } });
    return actor.getSnapshot().children.file;
  }
  const idle = () => waitFor(actor, (snapshot) => snapshot.matches("idle"));
  return { actor, start, idle, result, ...input };
}

it("blocks file commands during bootstrap and allows manual open after initialization fails", async () => {
  const error = Error("Cannot initialize project");
  const { actor, start, idle, load, open, fail, result } = fixture(async () => ({
    id: "starter",
    project: sample(),
  }));
  open.mockImplementationOnce(() => {
    throw error;
  });
  expect(actor.getSnapshot().matches("bootstrapping")).toBe(true);
  start("open");
  await idle();
  expect(load).not.toHaveBeenCalled();
  expect(fail).toHaveBeenCalledExactlyOnceWith(error);
  start("open");
  await idle();
  expect(load).toHaveBeenCalledExactlyOnceWith("open");
  expect(open).toHaveBeenLastCalledWith(result.project, result.id);
});

it.each(["success", "failure"])(
  "ignores bootstrap %s after the project changes",
  async (outcome) => {
    const pending = Promise.withResolvers<{ project: Project; id: string }>();
    const { idle, isCurrent, result, open, fail } = fixture(() => pending.promise);
    isCurrent.mockReturnValue(false);
    if (outcome === "success") {
      pending.resolve(result);
    } else {
      pending.reject(Error("Stale failure"));
    }
    await idle();
    expect(open).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  },
);

it("serializes commands through confirmation and save before opening a new folder", async () => {
  const { start, idle, save, load, confirmNew, importMedia, open, result, project } = fixture();
  const write = Promise.withResolvers<Project>();
  save.mockReturnValueOnce(write.promise);
  const command = start("new")!;
  await waitFor(command, (snapshot) => snapshot.matches("saving"));
  start("import");
  expect(confirmNew).toHaveBeenCalledExactlyOnceWith("original");
  expect(save).toHaveBeenCalledExactlyOnceWith(project);
  expect(load).not.toHaveBeenCalled();
  expect(importMedia).not.toHaveBeenCalled();
  write.resolve(project);
  await idle();
  expect(load).toHaveBeenCalledExactlyOnceWith("new");
  expect(open).toHaveBeenCalledExactlyOnceWith(result.project, result.id);
});

it("keeps the current cut after cancellation, failed save, or a cancelled picker and allows retry", async () => {
  const { start, idle, confirmNew, save, fail, load, open } = fixture();
  confirmNew.mockResolvedValueOnce("cancel");
  start("new");
  await idle();
  expect(save).not.toHaveBeenCalled();
  save.mockRejectedValueOnce(Error("Disk full"));
  start("new");
  await idle();
  expect(fail).toHaveBeenCalledExactlyOnceWith(Error("Disk full"));
  expect(load).not.toHaveBeenCalled();
  confirmNew.mockResolvedValueOnce("discard");
  load.mockResolvedValueOnce(null);
  start("new");
  await idle();
  expect(save).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  start("new");
  await idle();
  expect(open).toHaveBeenCalledOnce();
});

it.each(["open", "reload"] as const)(
  "blocks %s during export and respects discard cancellation",
  async (action) => {
    const { start, idle, confirmDiscard, confirmNew, load, fail } = fixture();
    start(action, { exporting: true });
    expect(fail).toHaveBeenCalledWith(Error("Wait for the export to finish"));
    expect(confirmDiscard).not.toHaveBeenCalled();
    confirmDiscard.mockReturnValueOnce(false);
    start(action);
    await idle();
    expect(load).not.toHaveBeenCalled();
    start(action);
    await idle();
    expect(load).toHaveBeenCalledExactlyOnceWith(action);
    expect(confirmNew).not.toHaveBeenCalled();
  },
);

it("uses the completed autosave snapshot to avoid duplicate writes and prompts", async () => {
  const { start, idle, project, save, confirmNew, load, onSaved } = fixture();
  const writing = Promise.resolve(project);
  start("save", { writing });
  await idle();
  expect(onSaved).toHaveBeenCalledOnce();
  start("new", { writing });
  await idle();
  expect(confirmNew).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(load).toHaveBeenCalledOnce();
  start("save", { writing: Promise.resolve(sample()) });
  await idle();
  expect(save).toHaveBeenCalledExactlyOnceWith(project);
});

it.each(["confirming", "saving", "opening", "importing"] as const)(
  "ignores stale results while %s",
  async (phase) => {
    const {
      start,
      idle,
      project,
      result,
      isCurrent,
      open,
      edit,
      fail,
      load,
      save,
      importMedia,
      confirmNew,
    } = fixture();
    const pending = Promise.withResolvers<void>();
    if (phase === "confirming") {
      confirmNew.mockImplementationOnce(async () => {
        await pending.promise;
        return "save";
      });
    } else if (phase === "saving") {
      save.mockReturnValueOnce(pending.promise.then(() => project));
    } else if (phase === "opening") {
      load.mockReturnValueOnce(pending.promise.then(() => result));
    } else {
      importMedia.mockReturnValueOnce(pending.promise.then(() => project.assets));
    }
    const command = start(phase === "importing" ? "replace" : "new")!;
    await waitFor(command, (state) => state.matches(phase));
    isCurrent.mockReturnValue(false);
    pending.resolve();
    await idle();
    expect(open).not.toHaveBeenCalled();
    expect(edit).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledTimes(phase === "opening" ? 1 : 0);
  },
);

it("ignores a late picker result after shutdown", async () => {
  const { actor, start, result, load, open } = fixture();
  const pending = Promise.withResolvers<typeof result>();
  load.mockReturnValueOnce(pending.promise);
  const file = start("open")!;
  await waitFor(file, (state) => state.matches("opening"));
  actor.stop();
  pending.resolve(result);
  await pending.promise;
  expect(file.getSnapshot().status).toBe("stopped");
  expect(open).not.toHaveBeenCalled();
});

it("imports a batch or replaces just the selected clip as a single edit", async () => {
  const { start, idle, project, importMedia, edit } = fixture();
  const replacement = { ...project.assets[0], id: "replacement" };
  const target = project.clips[0];
  importMedia.mockResolvedValue([replacement]);
  start("import", { target });
  await idle();
  expect(importMedia).toHaveBeenCalledWith(false);
  expect(edit).toHaveBeenCalledWith({ ...project, assets: [...project.assets, replacement] });
  start("replace", { target });
  await idle();
  expect(importMedia).toHaveBeenLastCalledWith(true);
  expect(edit).toHaveBeenCalledTimes(2);
  expect(edit).toHaveBeenLastCalledWith(
    expect.objectContaining({
      clips: [
        expect.objectContaining({ id: target.id, asset: replacement.id }),
        ...project.clips.slice(1),
      ],
    }),
  );
});
