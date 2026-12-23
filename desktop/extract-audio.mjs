import { readMetadata } from "./read-metadata.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assetSchema } from "../out/model.js";
import { planAudio, placeAudio } from "../out/audio.js";

// Only the broker chooses output names. A failed batch publishes no partial edit.
export async function extractAudio(session, project, input, worker, inside, current) {
  const plan = planAudio(project, input);
  if (!plan.eligible.length) {
    throw Error(plan.message);
  }
  const media = await inside(session.root, "media");
  const files = [];
  try {
    await readMetadata(plan.existing.values(), (asset) => inside(session.root, asset.path));
    // Array.fromAsync waits for each write before starting the next. On
    // failure there can be no late writes racing the rollback below.
    const created = await Array.fromAsync(plan.sources.values(), async (source) => {
      if (!current()) {
        throw Error("Project changed.");
      }
      const id = randomUUID();
      const meta = await worker(session, {
        op: "extract_audio",
        path: source.path,
        stream: plan.stream,
        id,
      });
      files.push(path.join(media, id + ".wav"));
      const stem = source.name.replace(/\.[^.]+$/, "").slice(0, 220);
      const suffix = plan.stream ? " " + (plan.stream + 1) : "";
      return assetSchema.parse({
        ...meta,
        id,
        name: stem + " audio" + suffix + ".wav",
        path: "media/" + id + ".wav",
        extractedFrom: { asset: source.id, stream: plan.stream },
      });
    });
    if (!current()) {
      throw Error("Project changed.");
    }
    return placeAudio(project, plan, created);
  } catch (error) {
    await Promise.all(files.map((file) => fs.unlink(file).catch(() => {})));
    throw error;
  }
}

export async function audioStreams(session, project, input, worker) {
  const plan = planAudio(project, input);
  // Both maps are keyed by the original video, including reused recordings.
  const sources = project.assets.filter(
    (source) => plan.sources.has(source.id) || plan.existing.has(source.id),
  );
  const counts = await readMetadata(sources, async (source) => {
    const streams =
      source.audioStreams ?? (await worker(session, { op: "audio_streams", path: source.path }));
    return z.int().min(1).max(256).parse(streams);
  });
  return Math.max(1, ...counts);
}
