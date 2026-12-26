import { createActor, waitFor } from "xstate";
import { expect, it, vi } from "vite-plus/test";
import { subscriptionSignIn } from "./subscription-sign-in";

function fixture() {
  const launch = vi.fn<() => Promise<number | null>>().mockResolvedValue(100);
  const check = vi
    .fn<(since: number) => Promise<"connected" | "waiting" | "failed">>()
    .mockResolvedValue("waiting");
  const refreshModels = vi.fn();
  const signOut = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
  const actor = createActor(subscriptionSignIn, {
    input: { launch, check, refreshModels, signOut },
  }).start();
  return { actor, launch, check, refreshModels, signOut };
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
  expect(actor.getSnapshot().matches({ available: "stopped" })).toBe(true);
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

it("signs out once, reloads the models and allows a retry after a failure", async () => {
  const { actor, launch, refreshModels, signOut } = fixture();
  signOut.mockRejectedValueOnce(Error("busy")).mockResolvedValueOnce(false);
  actor.send({ type: "SIGN_OUT" });
  actor.send({ type: "SIGN_OUT" });
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches({ available: "signOutFailed" }));
  expect(signOut).toHaveBeenCalledOnce();
  expect(launch).not.toHaveBeenCalled();
  expect(refreshModels).toHaveBeenCalledOnce();
  // Declining the confirmation leaves the account connected.
  actor.send({ type: "SIGN_OUT" });
  await waitFor(actor, (s) => s.matches({ available: "idle" }));
  actor.send({ type: "SIGN_OUT" });
  await waitFor(actor, (s) => s.matches({ available: "signedOut" }));
  actor.send({ type: "CONNECT" });
  await waitFor(actor, (s) => s.matches("waiting"));
  actor.send({ type: "SIGN_OUT" });
  expect(signOut).toHaveBeenCalledTimes(3);
  actor.stop();
});
