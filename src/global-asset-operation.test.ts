import { createActor, waitFor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { AssetChange, AssetOperation } from "./global-asset-operation";
import type { Asset, Project } from "./model";
import { projectOperation } from "./project-operation";
import { createProjectStore } from "./project-store";
import { sample } from "./sample";

function fixture() {
  const project = sample();
  const store = createProjectStore(project);
  const copy = { ...project.assets[0], id: "local", path: "media/local.mov" };
  const move: AssetChange = { action: "importGlobalAsset", assetId: "shared", move: true };
  const mutate = vi.fn<AssetOperation["mutate"]>(async () => copy);
  const save = vi.fn<AssetOperation["save"]>(async (snapshot) => snapshot);
  const pendingSave = vi.fn<AssetOperation["pendingSave"]>(() => null);
  const edit = vi.fn((next: Project) => {
    store.getState().edit(next);
    return true;
  });
  const fail = vi.fn();
  const changeTab = vi.fn();
  const actor = createActor(projectOperation).start();
  onTestFinished(() => {
    actor.stop();
  });
  function start(change: AssetChange = move) {
    const { project, revision } = store.getState();
    actor.send({
      type: "UPDATE_ASSETS",
      input: {
        change,
        project,
        revision,
        current: store.getState,
        mutate,
        save,
        pendingSave,
        edit,
        fail,
        changeTab,
      },
    });
  }
  const idle = () => waitFor(actor, (state) => state.matches("idle"));
  return {
    project,
    store,
    copy,
    mutate,
    save,
    pendingSave,
    edit,
    fail,
    changeTab,
    actor,
    start,
    idle,
  };
}

it("holds the project through the previous write, exact save and deletion", async () => {
  const { actor, start, idle, project, store, copy, mutate, pendingSave, save } = fixture();
  const previous = Promise.withResolvers<Project>();
  const writing = Promise.withResolvers<Project>();
  const removing = Promise.withResolvers<undefined>();
  pendingSave.mockReturnValue(previous.promise);
  save.mockReturnValue(writing.promise);
  mutate.mockResolvedValueOnce(copy).mockReturnValueOnce(removing.promise);
  start();
  start();
  actor.send({ type: "FINISH" });
  actor.send({ type: "OPEN" });
  await vi.waitFor(() => expect(pendingSave).toHaveBeenCalledOnce());
  expect(actor.getSnapshot().matches("updatingAssets")).toBe(true);
  expect(save).not.toHaveBeenCalled();
  const edited = store.getState().project;
  expect(edited.assets.at(-1)).toEqual(copy);
  previous.resolve(project);
  await vi.waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(edited));
  expect(mutate).toHaveBeenCalledOnce();
  writing.resolve(edited);
  await vi.waitFor(() =>
    expect(mutate).toHaveBeenLastCalledWith({ action: "deleteGlobalAsset", assetId: "shared" }),
  );
  expect(actor.getSnapshot().can({ type: "OPEN" })).toBe(false);
  removing.resolve(undefined);
  await idle();
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(store.getState().undo()).toBe(project);
  expect(store.getState().redo()).toBe(edited);
});

it.each(["import", "promote"])("keeps a changed project intact after a late %s", async (action) => {
  const { start, idle, mutate, project, store, copy, edit, fail } = fixture();
  const copying = Promise.withResolvers<Asset>();
  mutate.mockReturnValueOnce(copying.promise);
  start(
    action === "promote"
      ? { action: "promoteAsset", asset: project.assets[0], move: true }
      : undefined,
  );
  store.getState().reset(sample());
  copying.resolve(copy);
  await idle();
  expect(edit).not.toHaveBeenCalled();
  expect(mutate).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining("Project changed") }),
  );
});

it("does not overwrite an edit made while waiting for autosave", async () => {
  const { start, idle, pendingSave, save, project, store, mutate } = fixture();
  const writing = Promise.withResolvers<Project>();
  pendingSave.mockReturnValueOnce(writing.promise);
  start();
  await vi.waitFor(() => expect(pendingSave).toHaveBeenCalledOnce());
  store.getState().undo();
  writing.resolve(project);
  await idle();
  expect(save).not.toHaveBeenCalled();
  expect(mutate).toHaveBeenCalledOnce();
});

it.each(["revision", "snapshot"])("keeps the global asset on a stale save (%s)", async (stale) => {
  const { start, idle, save, project, store, mutate, fail } = fixture();
  save.mockImplementationOnce(async (snapshot) => {
    if (stale === "snapshot") {
      return project;
    }
    store.getState().undo();
    store.getState().redo();
    return snapshot;
  });
  start();
  await idle();
  expect(save).toHaveBeenCalledOnce();
  expect(mutate).toHaveBeenCalledOnce();
  expect(fail).toHaveBeenCalledOnce();
});

it("allows a fresh command after a failed import and stops if editing is declined", async () => {
  const { start, idle, mutate, save, edit, fail, changeTab } = fixture();
  const error = Error("Missing global file");
  mutate.mockRejectedValueOnce(error);
  start();
  await idle();
  expect(fail).toHaveBeenCalledWith(error);
  expect(edit).not.toHaveBeenCalled();
  edit.mockReturnValueOnce(false);
  start();
  await idle();
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(edit).toHaveBeenCalledOnce();
  expect(changeTab).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("copies into the project without saving or deleting the global asset", async () => {
  const { start, idle, copy, store, mutate, save, changeTab } = fixture();
  start({ action: "importGlobalAsset", assetId: "shared" });
  await idle();
  expect(store.getState().project.assets.at(-1)).toEqual(copy);
  expect(changeTab).toHaveBeenCalledWith("Media");
  expect(save).not.toHaveBeenCalled();
  expect(mutate).toHaveBeenCalledOnce();
});

it("checks capacity before copying media", async () => {
  const { start, idle, project, store, mutate, fail } = fixture();
  const assets = Array.from({ length: 500 }, (_, index) => ({
    ...project.assets[0],
    id: "a" + index,
  }));
  store.getState().reset({ ...project, assets });
  start();
  await idle();
  expect(mutate).not.toHaveBeenCalled();
  expect(fail).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining("500 assets") }),
  );
});

it("requires the imported file to be present in the applied project", async () => {
  const { start, idle, edit, project, store, mutate, save, fail } = fixture();
  edit.mockImplementationOnce(() => {
    store.getState().edit({ ...project });
    return true;
  });
  start();
  await idle();
  expect(fail).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
  expect(mutate).toHaveBeenCalledOnce();
});

it("leaves the saved import undoable if deleting the global copy fails", async () => {
  const { start, idle, project, copy, mutate, store, fail, save } = fixture();
  const error = Error("Unable to delete");
  mutate.mockResolvedValueOnce(copy).mockRejectedValueOnce(error);
  start();
  await idle();
  expect(fail).toHaveBeenCalledWith(error);
  expect(save).toHaveBeenCalledExactlyOnceWith(store.getState().project);
  expect(store.getState().undo()).toBe(project);
  expect(mutate).toHaveBeenCalledTimes(2);
});
