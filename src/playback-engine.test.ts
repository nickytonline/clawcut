import { createActor } from "xstate";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { playbackEngine } from "./playback-engine";
import type { PlaybackSession } from "./playback-engine";

function fixture() {
  const engine = createActor(playbackEngine).start();
  onTestFinished(() => {
    engine.stop();
  });
  const stop = vi.fn();
  const release = vi.fn();
  const run = vi.fn((_session: PlaybackSession) => release);
  function start(prime = true) {
    engine.send({ type: "START", now: 100, prime, stop, run });
    return run.mock.lastCall![0];
  }
  return { engine, start, run, release, stop };
}

it("primes once, ignores duplicate starts and only counts time after the decoder starts", () => {
  const { engine, start, run, release, stop } = fixture();
  const session = start();
  start(false);
  engine.send({ type: "RETRY", sourceFailed: true });
  expect(run).toHaveBeenCalledOnce();
  expect(session.priming()).toBe(true);
  session.send({ type: "OUTPUT", ready: false, paused: true, now: 1600 });
  session.send({ type: "OUTPUT", ready: false, paused: false, now: 2599 });
  expect(session.priming()).toBe(true);
  session.send({ type: "OUTPUT", ready: false, paused: false, now: 2600 });
  expect(session.priming()).toBe(false);
  session.send({ type: "OUTPUT", ready: false, paused: true, now: 2700 });
  expect(engine.getSnapshot().matches({ playing: "running" })).toBe(true);
  session.send({ type: "ENDED" });
  session.send({ type: "ENDED" });
  expect(engine.getSnapshot().matches("paused")).toBe(true);
  expect(release).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});

it("cancels priming and ignores output, failures and end from the cancelled session", () => {
  const { engine, start, release, stop } = fixture();
  const cancelled = start();
  engine.send({ type: "CANCEL" });
  expect(cancelled.active()).toBe(false);
  expect(release).toHaveBeenCalledOnce();
  const current = start();
  cancelled.send({ type: "OUTPUT", ready: true, paused: false, now: 150 });
  cancelled.send({ type: "FAILED", frame: 7 });
  cancelled.send({ type: "ENDED" });
  expect(current.priming()).toBe(true);
  current.send({ type: "OUTPUT", ready: true, paused: false, now: 160 });
  expect(current.priming()).toBe(false);
  engine.send({ type: "RESET" });
  expect(current.active()).toBe(false);
  expect(release).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
});

it("keeps errors on the failed frame and remounts sources only on a valid retry", () => {
  const { engine, start, stop, release } = fixture();
  const session = start(false);
  expect(session.priming()).toBe(false);
  session.send({ type: "FAILED", frame: 17 });
  engine.send({ type: "CANCEL" });
  engine.send({ type: "CUE", frame: 17 });
  expect(engine.getSnapshot().matches("failed")).toBe(true);
  expect(release).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
  engine.send({ type: "RETRY", sourceFailed: false });
  engine.send({ type: "RETRY", sourceFailed: false });
  expect(engine.getSnapshot().context.generation).toBe(1);
  expect(engine.getSnapshot().matches("paused")).toBe(true);
  engine.send({ type: "RETRY", sourceFailed: true });
  expect(engine.getSnapshot().context.generation).toBe(2);
  start().send({ type: "FAILED", frame: 17 });
  engine.send({ type: "CUE", frame: 18 });
  expect(engine.getSnapshot().matches("paused")).toBe(true);
  expect(engine.getSnapshot().context.generation).toBe(2);
});
