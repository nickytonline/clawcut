import { createActor, SimulatedClock, waitFor } from "xstate";
import { expect, it } from "vite-plus/test";
import { changeKind, watchMachine } from "./blood-watch.mjs";

function start() {
  const clock = new SimulatedClock();
  const builds = [];
  const errors = [];
  const build = ({ input, signal }) =>
    new Promise((resolve, reject) => {
      builds.push({ input, signal, resolve, reject });
    });
  const actor = createActor(
    watchMachine(build, (error) => errors.push(error)),
    { clock },
  ).start();
  return {
    clock,
    builds,
    errors,
    actor,
    save: (kind) => actor.send({ type: "CHANGE", kind }),
    until: (state) => waitFor(actor, (s) => s.matches(state)),
  };
}

it("reloads UI modules, rebuilds other Blood sources and ignores compiler output", () => {
  expect(changeKind("studio/src/view.blood")).toBe("frame");
  expect(changeKind(String.raw`studio\src\tracks.blood`)).toBe("frame");
  expect(changeKind("studio/src/skill_view.blood")).toBe("frame");
  expect(changeKind("studio/src/skill_settings.blood")).toBe("host");
  expect(changeKind("studio/src/window.blood")).toBe("host");
  expect(changeKind("dev/module.c")).toBe("host");
  expect(changeKind("src/timeline.blood")).toBe("resources");
  expect(changeKind("studio/icons.json")).toBe("resources");
  expect(changeKind(String.raw`studio\icons.png`)).toBe("resources");
  expect(changeKind("package.lock")).toBe("resources");
  expect(changeKind(".blood/cache/source.blood")).toBeUndefined();
  expect(changeKind("studio/src/.view.blood")).toBeUndefined();
  expect(changeKind("studio/src/view.blood~")).toBeUndefined();
});

it("coalesces saves and serializes edits that arrive during a build", async () => {
  const { clock, builds, save, until } = start();
  save("host");
  clock.increment(100);
  save("frame");
  clock.increment(149);
  expect(builds).toHaveLength(0);
  clock.increment(1);
  expect(builds[0].input).toBe("host");
  save("frame");
  save("resources");
  clock.increment(500);
  expect(builds).toHaveLength(1);
  builds[0].resolve();
  await until("settling");
  clock.increment(150);
  expect(builds[1].input).toBe("resources");
  builds[1].resolve();
  await until("waiting");
});

it("retains the failed build scope on retry, including saves queued before failure", async () => {
  const { clock, builds, errors, save, until } = start();
  save("resources");
  clock.increment(150);
  builds[0].reject("broken");
  await until("waiting");
  clock.increment(500);
  expect(builds).toHaveLength(1);
  save("frame");
  clock.increment(150);
  expect(builds[1].input).toBe("resources");
  save("host");
  builds[1].reject("still broken");
  await until("settling");
  clock.increment(150);
  expect(builds[2].input).toBe("resources");
  expect(errors).toEqual(["broken", "still broken"]);
  builds[2].resolve();
  await until("waiting");
  save("frame");
  clock.increment(150);
  expect(builds[3].input).toBe("frame");
});

it("cancels compilation on close and ignores late completions", async () => {
  const { clock, actor, builds, save } = start();
  save("frame");
  clock.increment(150);
  save("host");
  actor.stop();
  expect(builds[0].signal.aborted).toBe(true);
  builds[0].resolve();
  await Promise.resolve();
  clock.increment(300);
  expect(builds).toHaveLength(1);
});
