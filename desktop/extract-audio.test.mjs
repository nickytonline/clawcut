import { expect, it, vi } from "vite-plus/test";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { sample } from "../src/sample";
import { audioStreams, extractAudio } from "./extract-audio.mjs";

function recordings() {
  const project = sample();
  for (const asset of project.assets) {
    asset.audio = true;
  }
  return project;
}

it("probes independent recordings together and uses cached stream counts", async () => {
  const project = recordings();
  project.assets[0].audioStreams = 3;
  const gate = Promise.withResolvers();
  const worker = vi.fn(async (_session, job) => {
    if (job.path === project.assets[1].path) {
      await gate.promise;
    } else {
      gate.resolve();
    }
    return 2;
  });
  const result = await audioStreams({}, project, { clipIds: ["c0", "c1", "c2"] }, worker);
  expect(worker).toHaveBeenCalledTimes(2);
  expect(result).toBe(3);
});

it("stops extracting on project change and rolls back completed files", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "clawcut-wav-"));
  try {
    const project = recordings();
    let current = true;
    const worker = vi.fn(async (_session, { id }) => {
      await fs.writeFile(path.join(root, id + ".wav"), "audio");
      current = false;
      return { kind: "audio", frames: 360, audio: true, width: 0, height: 0, peaks: [] };
    });
    await expect(
      extractAudio(
        { root },
        project,
        { clipIds: ["c0", "c1"] },
        worker,
        async () => root,
        () => current,
      ),
    ).rejects.toThrow("Project changed");
    expect(worker).toHaveBeenCalledOnce();
    expect(await fs.readdir(root)).toEqual([]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
