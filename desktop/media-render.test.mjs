import { expect, it } from "vite-plus/test";
import { exactBytes, effective, recipe } from "./media-render.mjs";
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

it("keeps packaged speech separate from scripts and rejects malformed speech results", async () => {
  const job = { mode: "speech", frames: 60, text: "Hello" };
  expect(recipe.parse(job)).toEqual({ ...job, voice: "neutral", speed: 165, audio: true });
  for (const bad of [
    { text: " " },
    { text: "<audio>" },
    { text: "a".repeat(181) },
    { speed: 241 },
    { voice: "clone" },
    { script: "pass" },
    { audio: false },
  ]) {
    expect(recipe.safeParse({ ...job, ...bad }).success).toBe(false);
  }
  expect(Buffer.concat(await readSpeech("V", "123")).toString()).toBe("123");
  expect(Buffer.concat(await readSpeech("V12", "3")).toString()).toBe("123");
  await expect(readSpeech("F")).rejects.toThrow("face");
  await expect(readSpeech("L")).rejects.toThrow("too long");
  await expect(readSpeech("X123")).rejects.toThrow("Invalid");
  await expect(readSpeech("V12")).rejects.toThrow("Incomplete");
  await expect(readSpeech("V1234")).rejects.toThrow("Excess");
});

const readSpeech = (...chunks) =>
  Array.fromAsync(
    exactBytes(
      chunks.map((chunk) => Buffer.from(chunk)),
      3,
      true,
    ),
  );
