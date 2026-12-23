import { createActor, waitFor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { chatGPTSignIn } from "./chatgpt-sign-in";

function fixture() {
  const launch = vi.fn<() => Promise<number | null>>().mockResolvedValue(100);
  const check = vi
    .fn<(since: number) => Promise<"connected" | "waiting" | "failed">>()
    .mockResolvedValue("waiting");
  const refreshModels = vi.fn();
  const actor = createActor(chatGPTSignIn, { input: { launch, check, refreshModels } }).start();
  return { actor, launch, check, refreshModels };
}

it("blocks duplicate launches and lets the user retry a failed or declined launch", async () => {
  const { actor, launch, check } = fixture();
  launch.mockRejectedValueOnce(Error("Terminal unavailable")).mockResolvedValueOnce(null);
  actor.send({ type: "CONNECT" });
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches({ available: "launchFailed" }));
  expect(launch).toHaveBeenCalledOnce();
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches({ available: "idle" }));
  expect(check).not.toHaveBeenCalled();
  check.mockResolvedValueOnce("failed");
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches({ available: "failed" }));
  actor.send({ type: "REFRESH" });
  expect(actor.getSnapshot().matches({ available: "idle" })).toBe(true);
  actor.stop();
});

it("ignores a stopped check even after another attempt starts", async () => {
  const { actor, launch, check, refreshModels } = fixture();
  const first = Promise.withResolvers<"connected">();
  const next = Promise.withResolvers<"failed">();
  check.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches("waiting"));
  actor.send({ type: "CONNECT" });
  expect(launch).toHaveBeenCalledOnce();
  actor.send({ type: "STOP_WAITING" });
  launch.mockResolvedValueOnce(200);
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches("waiting"));
  first.resolve("connected");
  await first.promise;
  expect(check.mock.calls).toEqual([[100], [200]]);
  expect(refreshModels).toHaveBeenCalledOnce();
  next.resolve("failed");
  await waitFor(actor, (s) => s.matches({ available: "failed" }));
  actor.stop();
});

it("times out stalled checks and cancels the next poll when settings unmount", async () => {
  vi.useFakeTimers();
  const { actor, check } = fixture();
  try {
    check.mockReturnValueOnce(new Promise(() => {}));
    actor.send({ type: "CONNECT" });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(actor.getSnapshot().matches({ available: "timedOut" })).toBe(true);
    actor.send({ type: "CONNECT" });
    await vi.advanceTimersByTimeAsync(1500);
    expect(check).toHaveBeenCalledTimes(3);
    actor.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(check).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    actor.stop();
    vi.useRealTimers();
  }
});
