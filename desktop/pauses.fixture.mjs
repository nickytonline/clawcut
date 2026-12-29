import { python } from "./python.mjs";
import { scanPauses } from "./review-cuts.mjs";
import { execFileSync } from "node:child_process";
import path from "node:path";

// Two timeline instances of the same take. Only the first includes the
// quiet edges. The second has a one-second source offset.
export function preparePauses(project, folder) {
  project.clips[1].asset = "a0";
  project.clips[1].offset = 30;
  project.assets[0].audio = true;
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=s=64x32:r=30:d=12",
    "-f",
    "lavfi",
    "-i",
    "sine=sample_rate=48000:duration=12",
    "-af",
    "asetnsamples=n=1600,volume=0:enable='lt(n,15)+between(n,60,89)+gte(n,345)'",
    "-c:a",
    "pcm_s16le",
    path.join(folder, project.assets[0].path),
  ]);
}

export const scanRecording = (session, project, ids, _signal, includeEdges) =>
  scanPauses(
    project,
    ids,
    (job) =>
      JSON.parse(
        execFileSync(python, ["-B", "backend/media.py", session.root], {
          input: JSON.stringify(job),
          encoding: "utf8",
        }),
      ),
    includeEdges,
  );
