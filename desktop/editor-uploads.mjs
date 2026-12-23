import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assetSchema, fps, imagePreview } from "../out/model.js";

const decoded = imagePreview.extend({ extension: z.enum(["png", "jpg", "webp"]) });

export function preparedImage(meta, data, stem, log) {
  const { extension, ...preview } = decoded.parse(meta);
  if (preview.width * preview.height > 16_000_000) {
    throw Error("Image too large.");
  }
  return {
    preview,
    extension,
    name: stem + "." + extension,
    bytes: Buffer.from(data, "base64"),
    log,
  };
}

// FFmpeg needs a seekable input. Keep scratch files private to this request
// and remove them even when the Python worker is cancelled during decoding.
export async function inspectUpload(s, data, signal, extension, worker, inside) {
  if (!extension) {
    return worker(s, { op: "inspect-image", data }, signal);
  }
  const tmp = await inside(s.root, ".clawcut/tmp");
  const root = await fs.mkdtemp(path.join(tmp, "upload-"));
  try {
    await fs.mkdir(path.join(root, "media"));
    const relative = "media/input." + extension;
    await fs.writeFile(path.join(root, relative), Buffer.from(data, "base64"), { flag: "wx" });
    const meta = await worker({ root }, { op: "inspect-media", path: relative }, signal);
    if (meta.kind === "video") {
      meta.thumbnail = await fs.readFile(path.join(root, ".clawcut/input.jpg"), "base64");
    }
    return meta;
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

const mediaInfo = z.strictObject({
  kind: z.enum(["audio", "video"]),
  width: assetSchema.shape.width,
  height: assetSchema.shape.height,
  frames: assetSchema.shape.frames.max(300 * fps),
  audio: assetSchema.shape.audio,
  audioStreams: assetSchema.shape.audioStreams,
  peaks: assetSchema.shape.peaks,
  thumbnail: imagePreview.shape.thumbnail.optional(),
});
export function preparedMedia(meta, data, name, extension, log) {
  const { audio, audioStreams, peaks, ...preview } = mediaInfo.parse(meta);
  if (
    (preview.kind === "video") !== !!preview.thumbnail ||
    preview.width * preview.height > 16_000_000
  ) {
    throw Error("Invalid media preview.");
  }
  return {
    preview,
    audio,
    audioStreams,
    peaks,
    extension,
    name,
    bytes: Buffer.from(data, "base64"),
    log,
  };
}

// Both import routes use a desktop-generated filename and the decoded format.
// The display name never participates in filesystem access.
export async function writeUpload(s, upload, inside, current) {
  const { preview, extension, bytes, name, log } = upload;
  const id = randomUUID();
  const relative = "media/" + id + "." + extension;
  const asset = assetSchema.parse({
    id,
    name,
    path: relative,
    kind: preview.kind ?? "image",
    frames: preview.frames ?? 5 * fps,
    audio: upload.audio ?? false,
    audioStreams: upload.audioStreams,
    width: preview.width,
    height: preview.height,
    peaks: upload.peaks ?? [],
  });
  const [media, cache] = await Promise.all([inside(s.root, "media"), inside(s.root, ".clawcut")]);
  const file = path.join(media, id + "." + extension);
  const thumbnail = path.join(cache, id + ".jpg");
  if (!current()) {
    throw Error("Project changed.");
  }
  await fs.writeFile(file, bytes, { flag: "wx" });
  try {
    if (preview.thumbnail) {
      await fs.writeFile(thumbnail, Buffer.from(preview.thumbnail, "base64"), { flag: "wx" });
    }
    if (!current()) {
      if (preview.thumbnail) {
        await fs.unlink(thumbnail);
      }
      throw Error("Project changed.");
    }
  } catch (error) {
    await fs.unlink(file).catch(() => {});
    throw error;
  }
  log.record("Clawcut", "import.completed", "Asset added to project media");
  return asset;
}
