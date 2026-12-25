import { expect, it } from "vite-plus/test";
import { createActor, fromCallback, SimulatedClock } from "xstate";
import { backends, binary, desktopMachine } from "./native.mjs";

it.each([
  ["win32", ["cuda", "vulkan", "cpu"], "recognize.exe"],
  ["linux", ["cuda", "vulkan", "cpu"], "recognize"],
  ["darwin", ["metal", "cpu"], "recognize"],
])("keeps %s desktop selection native and architecture-specific", (os, order, executable) => {
  expect(backends(os)).toEqual(order);
  expect(binary("cpu", false, os, "x64").replaceAll("\\", "/")).toMatch(
    new RegExp(os + "-x64/cpu/" + executable + "$"),
  );
  expect(() => binary("webgpu", false, os)).toThrow();
});
function fixture(order = ["cuda", "vulkan", "cpu"]) {
  const requests = [];
  const stopped = [];
  const workers = [];
  const clock = new SimulatedClock();
  const machine = desktopMachine.provide({
    actors: {
      worker: fromCallback(({ input, sendBack, receive }) => {
        workers.push({
          backend: input.backend,
          line: (line) => sendBack({ type: "LINE", line }),
          fail: () => sendBack({ type: "FAILED", reason: "lost device" }),
        });
        receive(({ pcm }) => requests.push([input.backend, pcm]));
        return () => stopped.push(input.backend);
      }),
    },
  });
  const actor = createActor(machine, { clock, input: { order, windows: [1, 2] } }).start();
  return { actor, clock, workers, requests, stopped };
}

it("retries only the outstanding window and ignores stale worker replies", () => {
  const { actor, workers, requests, stopped } = fixture();
  workers[0].line("cuda");
  workers[0].line("[]");
  workers[0].fail();
  workers[1].line("vulkan");
  workers[0].line("[]");
  expect(actor.getSnapshot().matches({ active: "recognizing" })).toBe(true);
  workers[1].line("invalid json");
  workers[2].line("cpu");
  workers[2].line("[]");
  expect(requests).toEqual([
    ["cuda", 1],
    ["cuda", 2],
    ["vulkan", 2],
    ["cpu", 2],
  ]);
  expect(stopped).toEqual(["cuda", "vulkan", "cpu"]);
  expect(actor.getSnapshot().matches("complete")).toBe(true);
  expect(actor.getSnapshot().output.completed.map((r) => r.backend)).toEqual(["cuda", "cpu"]);
});

it("never silently measures CPU as Metal or loops after the final timeout", () => {
  const { actor, workers, requests, clock } = fixture(["metal", "cpu"]);
  workers[0].line("cpu");
  workers[1].line("cpu");
  clock.increment(120_001);
  expect(requests).toEqual([["cpu", 1]]);
  expect(actor.getSnapshot().matches("failed")).toBe(true);
});

it("times out startup and stops on cancellation without falling back again", () => {
  const { actor, workers, requests, clock, stopped } = fixture();
  clock.increment(30_001);
  workers[1].line("vulkan");
  actor.send({ type: "CANCEL" });
  workers[1].line("[]");
  workers[1].fail();
  expect(actor.getSnapshot().matches("cancelled")).toBe(true);
  expect(requests).toEqual([["vulkan", 1]]);
  expect(stopped).toEqual(["cuda", "vulkan"]);
  expect(workers).toHaveLength(2);
});
