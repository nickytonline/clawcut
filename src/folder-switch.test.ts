import { createActor, waitFor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { projectOperation, switchProjectFolder } from "./project-operation";
import { openedProject } from "./project-files";
import { sample } from "./sample";

function fixture() {
  const actor = createActor(projectOperation, { input: undefined }).start();
  onTestFinished(() => {
    actor.stop();
  });
  const result = { id: "next", project: sample() };
  const load = vi.fn(async () => result);
  const install = vi.fn();
  const isCurrent = vi.fn(() => true);
  const input = { dirty: false, exporting: false, isCurrent, load, install };
  const start = () => switchProjectFolder(actor, input);
  return { actor, start, input, result, load, install, isCurrent };
}

it("requires an idle, saved project with a current revision", async () => {
  const { actor, input, load, start, isCurrent } = fixture();
  await expect(switchProjectFolder(actor, { ...input, dirty: true })).rejects.toThrow("busy");
  await expect(switchProjectFolder(actor, { ...input, exporting: true })).rejects.toThrow("busy");
  isCurrent.mockReturnValueOnce(false);
  await expect(start()).rejects.toThrow("changed");
  expect(load).not.toHaveBeenCalled();
});

it("holds the project exclusively until the new listener is installed", async () => {
  const { actor, result, load, install, start } = fixture();
  const pending = Promise.withResolvers<typeof result>();
  load.mockReturnValueOnce(pending.promise);
  const first = start();
  await expect(start()).rejects.toThrow("busy");
  expect(actor.getSnapshot().matches("switchingFolder")).toBe(true);
  expect(load).toHaveBeenCalledOnce();
  expect(install).not.toHaveBeenCalled();
  actor.send({ type: "FOLDER_MOUNTED", id: result.id });
  pending.resolve(result);
  await waitFor(actor, (s) => s.matches("mountingFolder"));
  actor.send({ type: "FOLDER_MOUNTED", id: "previous" });
  await expect(start()).rejects.toThrow("busy");
  actor.send({ type: "FOLDER_MOUNTED", id: result.id });
  await expect(first).resolves.toBe(result.id);
  expect(install).toHaveBeenCalledExactlyOnceWith(result);
  expect(actor.getSnapshot().matches("idle")).toBe(true);
});

it("leaves the cut intact on invalid responses and desktop errors and allows a retry", async () => {
  const { actor, start, load, install, result } = fixture();
  load.mockImplementationOnce(async () => openedProject.parse({ ...result, id: "" }));
  await expect(start()).rejects.toThrow();
  load.mockRejectedValueOnce(Error("Missing folder"));
  await expect(start()).rejects.toThrow("Missing folder");
  expect(install).not.toHaveBeenCalled();
  const retry = start();
  await waitFor(actor, (s) => s.matches("mountingFolder"));
  actor.send({ type: "FOLDER_MOUNTED", id: result.id });
  await expect(retry).resolves.toBe(result.id);
  expect(install).toHaveBeenCalledOnce();
});

it("rejects stale results and ignores completions after the editor stops", async () => {
  const { actor, start, isCurrent, load, result, install } = fixture();
  const first = start();
  isCurrent.mockReturnValue(false);
  await expect(first).rejects.toThrow("changed");
  isCurrent.mockReturnValue(true);
  const pending = Promise.withResolvers<typeof result>();
  load.mockReturnValueOnce(pending.promise);
  const second = start();
  actor.stop();
  pending.resolve(result);
  await expect(second).rejects.toThrow("cancelled");
  expect(install).not.toHaveBeenCalled();
});

it("rejects the switch when the editor closes before the new bridge mounts", async () => {
  const { actor, start } = fixture();
  const switching = start();
  await waitFor(actor, (s) => s.matches("mountingFolder"));
  actor.stop();
  await expect(switching).rejects.toThrow();
});
