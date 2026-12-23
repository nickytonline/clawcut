import { createActor, waitFor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import type { AudioOperation } from "./audio-operation";
import type { Project } from "./model";
import { projectOperation } from "./project-operation";
import { createProjectStore } from "./project-store";
import { sample } from "./sample";

function fixture() {
  const project = sample();
  Object.assign(project.assets[0], { audio: true, audioStreams: 2 });
  const store = createProjectStore(project);
  const operations = createActor(projectOperation).start();
  onTestFinished(() => {
    operations.stop();
  });
  const next = { ...project, name: "Extracted" };
  const probe = vi.fn(async () => 1);
  const extract = vi.fn<AudioOperation["extract"]>(async () => next);
  const edit = vi.fn((result: Project) => {
    store.getState().edit(result);
    return true;
  });
  const fail = vi.fn();
  const notify = vi.fn();
  function start(clipIds = ["c0"]) {
    const { project, revision } = store.getState();
    operations.send({
      type: "EXTRACT_AUDIO",
      input: {
        project,
        clipIds,
        isCurrent: () => store.getState().revision === revision,
        probe,
        extract,
        edit,
        fail,
        notify,
      },
    });
    return operations.getSnapshot().children.audio!;
  }
  const idle = () => waitFor(operations, (state) => state.matches("idle"));
  return { project, store, operations, next, probe, extract, edit, fail, notify, start, idle };
}

it("holds the project from checking through one default extraction and reports skipped clips", async () => {
  const { start, idle, operations, probe, extract, store, project, next, notify } = fixture();
  const request = Promise.withResolvers<Project>();
  extract.mockReturnValueOnce(request.promise);
  const audio = start(["c0", "c1"]);
  start();
  audio.send({ type: "CHOOSE", stream: 1 });
  operations.send({ type: "FINISH" });
  await waitFor(audio, (state) => state.matches("extracting"));
  expect(probe).toHaveBeenCalledOnce();
  expect(operations.getSnapshot().can({ type: "OPEN" })).toBe(false);
  expect(extract).toHaveBeenCalledExactlyOnceWith({ clipIds: ["c0", "c1"], stream: undefined });
  audio.send({ type: "CANCEL" });
  request.resolve(next);
  await idle();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("Skipped 1 without"));
  expect(store.getState().undo()).toBe(project);
  expect(store.getState().redo()).toBe(next);
});

it("keeps the choice until cancellation and accepts only a valid stream from the active chooser", async () => {
  const { start, idle, operations, probe, extract, edit } = fixture();
  probe.mockResolvedValue(2);
  const first = start();
  await waitFor(first, (state) => state.matches("choosing"));
  operations.send({ type: "FINISH" });
  expect(operations.getSnapshot().can({ type: "OPEN" })).toBe(false);
  first.send({ type: "CANCEL" });
  await idle();
  expect(operations.getSnapshot().children.audio).toBeUndefined();
  const second = start();
  await waitFor(second, (state) => state.matches("choosing"));
  first.send({ type: "CHOOSE", stream: 1 });
  for (const stream of [-1, 0.5, 2]) {
    second.send({ type: "CHOOSE", stream });
  }
  expect(extract).not.toHaveBeenCalled();
  second.send({ type: "CHOOSE", stream: 1 });
  second.send({ type: "CHOOSE", stream: 0 });
  await idle();
  expect(extract).toHaveBeenCalledExactlyOnceWith({ clipIds: ["c0"], stream: 1 });
  expect(edit).toHaveBeenCalledOnce();
});

it("rechecks mixed sources for the selected stream without probing twice", async () => {
  const { start, idle, project, probe, extract, notify } = fixture();
  Object.assign(project.assets[1], { audio: true, audioStreams: 1 });
  probe.mockResolvedValue(2);
  const audio = start(["c0", "c1"]);
  await waitFor(audio, (state) => state.matches("choosing"));
  audio.send({ type: "CHOOSE", stream: 1 });
  await idle();
  expect(probe).toHaveBeenCalledOnce();
  expect(extract).toHaveBeenCalledExactlyOnceWith({ clipIds: ["c0", "c1"], stream: 1 });
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("Skipped 1 without"));
});

it.each(["probe", "choice", "extraction"])(
  "rejects a stale %s without editing the new cut",
  async (phase) => {
    const { start, idle, store, next, probe, extract, edit, fail, notify } = fixture();
    const checking = Promise.withResolvers<number>();
    const extracting = Promise.withResolvers<Project>();
    if (phase === "probe") {
      probe.mockReturnValueOnce(checking.promise);
    } else if (phase === "choice") {
      probe.mockResolvedValue(2);
    } else {
      extract.mockReturnValueOnce(extracting.promise);
    }
    const audio = start();
    if (phase !== "probe") {
      await waitFor(audio, (state) =>
        state.matches(phase === "choice" ? "choosing" : "extracting"),
      );
    }
    store.getState().reset(sample());
    if (phase === "probe") {
      checking.resolve(1);
    } else if (phase === "choice") {
      audio.send({ type: "CHOOSE", stream: 0 });
    } else {
      extracting.resolve(next);
    }
    await idle();
    expect(fail).toHaveBeenCalledWith(Error("Project changed. Select the clips again."));
    expect(extract).toHaveBeenCalledTimes(phase === "extraction" ? 1 : 0);
    expect(edit).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  },
);

it("skips desktop work for silent selections and suppresses notices for declined edits", async () => {
  const { start, idle, probe, edit, notify } = fixture();
  start(["c1"]);
  await idle();
  expect(probe).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("No audio to extract"));
  edit.mockReturnValueOnce(false);
  start(["c0", "c1"]);
  await idle();
  expect(edit).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
});

it.each(["probe", "extraction"])(
  "releases the project for retry after a failed %s",
  async (phase) => {
    const { start, idle, probe, extract, edit, fail } = fixture();
    const error = Error("Media unavailable");
    (phase === "probe" ? probe : extract).mockRejectedValueOnce(error);
    start();
    await idle();
    expect(fail).toHaveBeenCalledExactlyOnceWith(error);
    expect(edit).not.toHaveBeenCalled();
    start();
    await idle();
    expect(edit).toHaveBeenCalledOnce();
  },
);

it("ignores late extraction results when the editor stops", async () => {
  const { start, operations, extract, edit, next, notify } = fixture();
  const request = Promise.withResolvers<Project>();
  extract.mockReturnValueOnce(request.promise);
  const audio = start(["c0", "c1"]);
  await waitFor(audio, (state) => state.matches("extracting"));
  operations.stop();
  request.resolve(next);
  await request.promise;
  expect(audio.getSnapshot().status).toBe("stopped");
  expect(edit).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});
