import { expect, it, vi } from "vite-plus/test";
import { createActor, SimulatedClock, toPromise, waitFor } from "xstate";
import { fileThresholdBytes } from "../out/render-limits.js";
import fs from "node:fs/promises";
import path from "node:path";
import {
  constrainWorkload,
  findDocker,
  limitError,
  projectLimits,
  renderLimitReply,
  renderJob,
  removeSandbox,
} from "./media-sandbox.mjs";

const sandbox = { name: "test", id: "099290eb-4f12-42cc-a974-c84b67577c9a" };
const container = "a".repeat(64);

it("bounds custom limits, keeps defaults independent and honors stricter launch settings", () => {
  expect(projectLimits({}, {}).limits).toEqual({ fileMiB: 64, memoryMiB: 2048 });
  expect(projectLimits({ fileMiB: 2048, memoryMiB: 8192 }, {}).limits).toEqual({
    fileMiB: 2048,
    memoryMiB: 8192,
  });
  expect(
    projectLimits({ fileMiB: 1536, memoryMiB: 4096 }, { CLAWCUT_RENDER_MEMORY_MIB: "512" }),
  ).toEqual({
    limits: { fileMiB: 512, memoryMiB: 512 },
    maxMemoryMiB: 512,
  });
  expect(() => projectLimits({ fileMiB: 2049 }, {})).toThrow();
  expect(() => projectLimits({ memoryMiB: 8193 }, {})).toThrow();
  expect(() => projectLimits({ memoryMiB: 512, fileMiB: 513 }, {})).toThrow();
  expect(() => projectLimits({}, { CLAWCUT_RENDER_MEMORY_MIB: "4096" })).toThrow("256–2048");
  const reduced = limitError(73, { fileBytes: 64 * 1024 ** 2, reduced: true });
  expect(reduced.message).toContain("Docker or your system limited files to 64 MiB");
  expect(reduced.message).not.toContain("Project Settings");
  expect(renderLimitReply(reduced).renderLimit).toBe("fixed");
});

it("offers settings only for project limits and never classifies errors by their wording", () => {
  const file = limitError(73, { fileBytes: 64 * 1024 ** 2 });
  expect(renderLimitReply(file)).toEqual({
    renderLimit: "file",
    limitMiB: 64,
    nextFileMiB: 256,
    message: expect.stringContaining("64 MiB per file"),
  });
  expect(file.message).toContain("Docker");
  expect(renderLimitReply(limitError(71)).renderLimit).toBe("memory");
  for (const code of [72, 74, 152]) {
    expect(renderLimitReply(limitError(code)).renderLimit).toBe("fixed");
  }
  expect(() => renderLimitReply(Error(file.message))).toThrow(file.message);
});

function limit(code, memoryMiB, maxMemoryMiB, fileMiB = 64) {
  return renderLimitReply(
    limitError(code, { memoryMiB, maxMemoryMiB, fileBytes: fileMiB * 1024 ** 2 }),
  );
}

it("only offers a setting that can help within launch and project ceilings", () => {
  for (const code of [71, 137]) {
    expect(limit(code, 512, 512)).toMatchObject({
      renderLimit: "fixed",
      message: expect.stringContaining("launch maximum of 512 MiB"),
    });
    expect(limit(code, 8192, 8192).renderLimit).toBe("fixed");
  }
  expect(limit(137, 512, 1024)).toMatchObject({
    renderLimit: "memoryOrCpu",
    limitMiB: 512,
    message: expect.stringContaining("More memory may help"),
  });
  expect(limit(71, 512, 1024)).toMatchObject({ renderLimit: "memory", limitMiB: 512 });
  expect(limit(73, 512, 512, 512).renderLimit).toBe("fixed");
  expect(limit(73, 4096, 8192, 2048).renderLimit).toBe("fixed");
  expect(limit(73, 512, 1024, 512)).toMatchObject({
    renderLimit: "file",
    limitMiB: 512,
    message: expect.stringContaining("Increase render memory first"),
  });
});

const reply = (file, storage, memoryMiB = 2048) =>
  renderLimitReply(
    limitError(73, { fileBytes: file * 1024 ** 2, storageBytes: storage * 1024 ** 2, memoryMiB }),
  );

it("keeps 20% of the suggested preset free for a known write, subject to hard ceilings", () => {
  const mib = 1024 ** 2;
  const known = (bytes, memoryMiB = 2048) => {
    const index = fileThresholdBytes.findIndex((threshold) => bytes <= threshold);
    const code = 80 + (index < 0 ? fileThresholdBytes.length : index);
    return limit(code, memoryMiB, 8192).nextFileMiB;
  };
  expect(known(100 * mib)).toBe(128);
  const boundary = Math.floor(128 * mib * 0.8);
  expect(known(boundary)).toBe(128);
  expect(known(boundary + 1)).toBe(256);
  expect(known(127 * mib)).toBe(256);
  expect(known(129 * mib)).toBe(256);
  expect(known(400 * mib)).toBe(512);
  expect(known(400 * mib, 256)).toBeUndefined();
  expect(known(2048 * mib)).toBeUndefined();
  expect(limit(80, 2048, 8192).nextFileMiB).toBeUndefined();
  expect(limitError(87)).toBeUndefined();
});

it("skips one preset for unknown streams unless memory or storage leaves only one", () => {
  expect(reply(64, 64).renderLimit).toBe("fixed");
  expect(reply(64, 100).nextFileMiB).toBeUndefined();
  expect(reply(64, 128).nextFileMiB).toBe(128);
  expect(reply(64, 2048).nextFileMiB).toBe(256);
  expect(reply(65, 256).nextFileMiB).toBe(256);
  expect(reply(128, 1024).nextFileMiB).toBe(512);
  expect(reply(129, 2048).nextFileMiB).toBe(512);
  expect(reply(128, 2048, 256).nextFileMiB).toBe(256);
  expect(reply(1024, 2048).nextFileMiB).toBe(2048);
  expect(limit(153, 2048, 8192).nextFileMiB).toBe(256);
  expect(reply(256, 2048, 256).nextFileMiB).toBeUndefined();
  expect(reply(2048, 4096).nextFileMiB).toBeUndefined();
  expect(limit(75, 4096, 8192).renderLimit).toBe("fixed");
  expect(limit(76, 4096, 8192, 2048)).toMatchObject({ renderLimit: "memory", limitMiB: 4096 });
});

it("tightens only the OpenShell workload selected by exact identity and role", async () => {
  const docker = vi
    .fn()
    .mockResolvedValueOnce({ stdout: container + "\n" })
    .mockResolvedValueOnce({ stdout: "2048" });
  await constrainWorkload(sandbox.name, sandbox, 2 ** 31, docker);
  expect(docker.mock.calls[0]).toEqual([
    "ps",
    "--no-trunc",
    "--quiet",
    "--filter",
    "label=openshell.ai/managed-by=openshell",
    "--filter",
    "label=openshell.ai/sandbox-name=test",
    "--filter",
    "label=openshell.ai/sandbox-id=" + sandbox.id,
    "--filter",
    "label=openshell.ai/isolation-role=sandbox",
  ]);
  expect(docker.mock.calls[1]).toEqual([
    "inspect",
    "--format",
    "{{json .HostConfig.PidsLimit}}",
    container,
  ]);
  expect(docker.mock.calls[2]).toEqual([
    "update",
    "--memory-swap",
    String(2 ** 31),
    "--pids-limit",
    "64",
    container,
  ]);
  docker
    .mockClear()
    .mockResolvedValueOnce({ stdout: container })
    .mockResolvedValueOnce({ stdout: "32" });
  await constrainWorkload(sandbox.name, sandbox, 2 ** 31, docker);
  expect(docker.mock.calls[2].at(-2)).toBe("32");
  for (const stdout of ["", "-a", container + "\n" + "b".repeat(64)]) {
    docker.mockClear().mockResolvedValue({ stdout });
    await expect(constrainWorkload(sandbox.name, sandbox, 2 ** 31, docker)).rejects.toThrow();
    expect(docker).toHaveBeenCalledOnce();
  }
  docker.mockClear();
  await expect(constrainWorkload("other", sandbox, 2 ** 31, docker)).rejects.toThrow();
  expect(docker).not.toHaveBeenCalled();
});

function start(overrides = {}) {
  const clock = new SimulatedClock();
  const input = {
    seconds: 120,
    prepare: vi.fn().mockResolvedValue(),
    render: vi.fn().mockResolvedValue(),
    cleanup: vi.fn().mockResolvedValue(),
    ...overrides,
  };
  const actor = createActor(renderJob, { clock, input }).start();
  return { ...input, actor, clock, result: toPromise(actor) };
}

it("waits for cleanup on success and rejects a failed isolation check before transfer", async () => {
  const pending = Promise.withResolvers();
  const job = start({ cleanup: () => pending.promise });
  await waitFor(job.actor, (state) => state.matches("cleaning"));
  expect(job.render).toHaveBeenCalledOnce();
  job.actor.send({ type: "CANCEL", reason: Error("too late") });
  expect(job.actor.getSnapshot().matches("cleaning")).toBe(true);
  pending.resolve();
  expect(await job.result).toBeUndefined();
  const failed = start({ prepare: () => Promise.reject(Error("private details")) });
  expect((await failed.result).message).toContain("Could not verify");
  expect(failed.render).not.toHaveBeenCalled();
  expect(failed.cleanup).toHaveBeenCalledOnce();
});

it("starts the execution deadline after transfer and aborts rendering before cleanup", async () => {
  const ready = Promise.withResolvers();
  const late = Promise.withResolvers();
  const render = vi.fn(() => late.promise);
  const job = start({ prepare: () => ready.promise, render });
  job.clock.increment(55_000);
  ready.resolve();
  await waitFor(job.actor, (state) => state.matches({ active: "rendering" }));
  job.clock.increment(119_000);
  expect(job.actor.getSnapshot().matches({ active: "rendering" })).toBe(true);
  job.clock.increment(1000);
  expect((await job.result).message).toContain("timed out after 120 seconds");
  expect(render.mock.calls[0][0].aborted).toBe(true);
  late.resolve();
  expect(job.cleanup).toHaveBeenCalledOnce();
});

it("ignores late preparation after cancellation and cleans up exactly once", async () => {
  const pending = Promise.withResolvers();
  const prepare = vi.fn(() => pending.promise);
  const job = start({ prepare });
  job.actor.send({ type: "CANCEL", reason: Error("cancelled") });
  pending.resolve();
  expect((await job.result).message).toBe("cancelled");
  expect(prepare.mock.calls[0][0].aborted).toBe(true);
  expect(job.render).not.toHaveBeenCalled();
  expect(job.cleanup).toHaveBeenCalledOnce();
});

it("reports fixed limit messages, discards arbitrary errors and surfaces cleanup failures", async () => {
  for (const [code, limit] of [
    [71, "memory"],
    [72, "process"],
    [73, "file size"],
  ]) {
    const job = start({ render: () => Promise.reject(limitError(code)) });
    const message = (await job.result).message;
    expect(message).toContain(limit);
    expect(message).not.toContain("OpenShell");
    expect(job.cleanup).toHaveBeenCalledOnce();
  }
  const failed = start({
    render: () => Promise.reject(Error("private diagnostics")),
    cleanup: () => Promise.reject(Error("private details")),
  });
  expect((await failed.result).message).toMatch(/complete animation.*temporary files/);
  expect((await failed.result).message).not.toContain("private");
});

it("bounds setup and transfer without ever starting a late render", async () => {
  const pending = Promise.withResolvers();
  const job = start({ transfer: () => pending.promise });
  await waitFor(job.actor, (state) => state.matches({ active: "transferring" }));
  job.clock.increment(180_000);
  pending.resolve();
  expect((await job.result).message).toContain("180 seconds");
  expect(job.render).not.toHaveBeenCalled();
  expect(job.cleanup).toHaveBeenCalledOnce();
});

it("verifies removal after a lost acknowledgement", async () => {
  const remove = vi.fn().mockRejectedValue(Error("lost reply"));
  const remaining = vi.fn().mockResolvedValue({ stdout: "" });
  await removeSandbox(remove, remaining, true);
  expect(remaining).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
});

it("accepts an earlier deletion acknowledgement only after rechecking interrupted creation", async () => {
  const creation = Promise.withResolvers();
  const kill = vi.fn();
  const pending = Object.assign(creation.promise, { child: { kill } });
  const remove = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(Error("not found"));
  const remaining = vi.fn().mockResolvedValue({ stdout: "" });
  const cleanup = removeSandbox(remove, remaining, false, pending);
  await Promise.resolve();
  expect(remove).not.toHaveBeenCalled();
  creation.resolve();
  await cleanup;
  expect(kill).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remaining.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
    remove.mock.invocationCallOrder[1],
  );
});

it("bounds a stalled create before deleting and checking the Docker workload", async () => {
  const creation = Promise.withResolvers();
  const kill = vi.fn(() => creation.reject(Error("creation interrupted")));
  const pending = Object.assign(creation.promise, { child: { kill } });
  const remove = vi.fn().mockResolvedValue(undefined);
  const remaining = vi.fn().mockResolvedValue({ stdout: "" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let cleanup;
  try {
    cleanup = removeSandbox(remove, remaining, false, pending);
    vi.advanceTimersByTime(4999);
    expect(kill).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(kill).toHaveBeenCalledWith("SIGKILL");
  } finally {
    vi.useRealTimers();
  }
  await cleanup;
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remaining.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
    remove.mock.invocationCallOrder[1],
  );
});

it("withholds even a complete render if cleanup cannot be confirmed", async () => {
  const job = start({ cleanup: () => Promise.reject(Error("private details")) });
  const error = await job.result;
  expect(job.render).toHaveBeenCalledOnce();
  expect(error.message).toContain("temporary files");
  expect(error.message).not.toContain("private");
});

it("resolves the Docker Desktop executable without a login PATH and skips relative entries", async () => {
  const env = { ProgramFiles: path.resolve("programs"), PATH: "relative" };
  const file = path.join(env.ProgramFiles, "Docker", "Docker", "resources", "bin", "docker.exe");
  const access = vi.spyOn(fs, "access").mockResolvedValue();
  const stat = vi.spyOn(fs, "stat").mockResolvedValue({ isFile: () => true });
  try {
    expect(await findDocker(env, "win32")).toBe(file);
    expect(access).toHaveBeenCalledOnce();
    access.mockRejectedValue(Error("missing"));
    await expect(findDocker(env, "win32")).rejects.toThrow("Docker CLI not found");
  } finally {
    access.mockRestore();
    stat.mockRestore();
  }
});
