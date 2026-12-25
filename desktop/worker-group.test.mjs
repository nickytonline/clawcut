import { expect, it, vi } from "vite-plus/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { cancelGroup, canSuspend, suspension } from "./worker-group.mjs";

// The parent mirrors the media worker: it runs a child in the same group and
// cleans up on SIGTERM. Only the child writes, so ticks prove the group moves.
const parent = `
const { spawn } = require("node:child_process");
const tick = 'setInterval(() => process.stdout.write("."), 20)';
spawn(process.execPath, ["-e", tick], { stdio: ["ignore", "inherit", "ignore"] });
process.on("SIGTERM", () => process.stdout.write("cleaned", () => process.exit(1)));
`;
function start(t) {
  const child = spawn(process.execPath, ["-e", parent], { detached: true });
  t.onTestFinished(() => {
    cancelGroup(child);
  });
  const output = { text: "" };
  child.stdout.on("data", (d) => (output.text += d));
  const ticks = () => vi.waitFor(() => expect(output.text).toContain("."), { timeout: 5000 });
  return { child, output, ticks };
}
async function still(output) {
  // Let output written before the stop arrive.
  await delay(100);
  const { length } = output.text;
  await delay(200);
  expect(output.text).toHaveLength(length);
  return length;
}

it.skipIf(!canSuspend)("holds and continues a worker and its child", async (t) => {
  const { child, output, ticks } = start(t);
  const group = suspension();
  group.add(child);
  await ticks();
  group.suspend();
  const length = await still(output);
  group.resume();
  await vi.waitFor(() => expect(output.text.length).toBeGreaterThan(length));
});

it.skipIf(!canSuspend)("lets a held worker clean up and exit when cancelled", async (t) => {
  const { child, output, ticks } = start(t);
  const group = suspension();
  group.add(child);
  await ticks();
  group.suspend();
  await still(output);
  const closed = once(child, "close");
  cancelGroup(child);
  await closed;
  expect(output.text).toContain("cleaned");
  // Signals after exit are ignored.
  group.resume();
  cancelGroup(child);
});

it.skipIf(!canSuspend)("holds a worker that starts during playback", async (t) => {
  const group = suspension();
  group.suspend();
  const { child, output, ticks } = start(t);
  group.add(child);
  await still(output);
  expect(output.text).toBe("");
  group.resume();
  await ticks();
});
