import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vite-plus/test";
import { compile, empty, apply, addClip, projectSchema, assetSchema, reportSchema } from "./model";

it("renders a reviewed trim from the shared plan and keeps the original export", () => {
  const root = mkdtempSync(join(tmpdir(), "clawcut-"));
  const worker = (job: object): object => {
    const result: unknown = JSON.parse(
      execFileSync("python3", ["backend/media.py", root], {
        input: JSON.stringify(job),
        encoding: "utf8",
      }),
    );
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw Error("Expected a media worker response object");
    }
    return result;
  };
  try {
    mkdirSync(join(root, "media"));
    const path = "media/test.mp4";
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=256x144:r=30:d=1",
      join(root, path),
    ]);
    const meta = worker({ op: "prepare", path });
    const a = assetSchema.parse({ ...meta, id: "test", name: "Demo", path });
    const original = addClip({ ...empty("Demo"), assets: [a] }, a, "video");
    const next = apply(original, [{ op: "trim", id: original.clips[0].id, offset: 4, frames: 20 }]);
    for (const p of [original, next]) {
      const plan = compile(p);
      const report = reportSchema.parse(worker({ op: "export", project: p, plan }));
      expect(report.checks[0]).toContain(String(plan.duration * 2) + " frames at 60 fps");
      expect(projectSchema.parse(report.project)).toEqual(p);
    }
    const before = reportSchema.parse(
      JSON.parse(readFileSync(join(root, "exports/v001/report.json"), "utf8")),
    );
    expect(compile(before.project).duration).toBe(30);
    expect(compile(next).duration).toBe(20);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
