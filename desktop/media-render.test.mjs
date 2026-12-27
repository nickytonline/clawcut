import { expect, it } from "vite-plus/test";
import { effective } from "./media-sandbox.mjs";
import { checkRenderExit, exactBytes, recipe } from "./media-render.mjs";
import { parse } from "yaml";
import { readFile } from "node:fs/promises";

it("requires a verified offline sandbox policy before any media transfer", async () => {
  const policy = parse(
    await readFile(new URL("./media-sandbox/policy.yaml", import.meta.url), "utf8"),
  );
  const result = { status: "effective", scope: "sandbox", policy_source: "sandbox", policy };
  expect(effective.safeParse(result).success).toBe(true);
  expect(effective.safeParse({ ...result, policy_source: "global" }).success).toBe(false);
  for (const change of [
    { network_policies: { outside: {} } },
    { process: { run_as_user: "0", run_as_group: "0" } },
    { landlock: { compatibility: "best_effort" } },
    { filesystem_policy: { ...policy.filesystem_policy, read_write: ["/"] } },
  ]) {
    expect(effective.safeParse({ ...result, policy: { ...policy, ...change } }).success).toBe(
      false,
    );
  }
});

it("checks kernel events independently even after a complete stream and clean exit", () => {
  expect(() => checkRenderExit(0, true, "0\n")).not.toThrow();
  for (const counter of [undefined, "", "bad", "71", "72", "76"]) {
    expect(() => checkRenderExit(0, true, counter)).toThrow();
  }
  expect(() => checkRenderExit(0, false, "0")).toThrow();
  expect(() => checkRenderExit(137, false, "71")).toThrow("memory limit");
});
it("limits recipes, refuses extra tool arguments and rejects short or long frame streams", async () => {
  const job = { mode: "pixels", frames: 150, audio: false, script: "def frame(t): return source" };
  expect(recipe.parse(job)).toEqual(job);
  for (const bad of [
    { frames: 301 },
    { frames: 0 },
    { script: "" },
    { path: "out.mp4" },
    { mode: "shell" },
  ]) {
    expect(recipe.safeParse({ ...job, ...bad }).success).toBe(false);
  }
  const chunks = [Buffer.alloc(4), Buffer.alloc(2)];
  const read = (size) => Array.fromAsync(exactBytes(chunks, size));
  await expect(read(6)).resolves.toHaveLength(2);
  await expect(read(5)).rejects.toThrow("Excess");
  await expect(read(7)).rejects.toThrow("Incomplete");
});
