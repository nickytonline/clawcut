import { z } from "zod";

const byte = z.int().min(0).max(255);
const rgb = z.tuple([byte, byte, byte]);
const samples = z.array(z.int().min(0).max(299)).min(1).max(6);
const coordinate = z.int().min(0).max(1280);
// Nothing free-form can enter an agent prompt from media. In particular, a
// caption containing instructions must never become a message to the model.
const report = z.strictObject({
  width: z.literal(1280).or(z.literal(720)),
  height: z.literal(1280).or(z.literal(720)),
  samples,
  colors: z.array(rgb).length(6),
  motion: z.array(byte).length(6),
  ocr: z.boolean(),
  regions: z
    .array(
      z.strictObject({
        box: z.tuple([coordinate, coordinate, coordinate, coordinate]),
        seen: samples,
        requestMatch: z.boolean(),
        filenameMatch: z.boolean(),
        background: rgb.optional(),
      }),
    )
    .max(12),
});

export async function inspectClip(project, clip, question, analyze, signal) {
  if (!clip || !["video", "image"].includes(clip.kind) || clip.frames > 300) {
    throw Error("Select an image or video clip up to 10 seconds. Split a longer clip first.");
  }
  const asset = project.assets.find((a) => a.id === clip.asset);
  const result = report.parse(
    await analyze(
      {
        op: "inspect-clip",
        clip,
        question,
        filename: asset.name,
        portrait: project.portrait,
      },
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    ),
  );
  signal.throwIfAborted();
  const samples = new Set(result.samples);
  if (
    result.width !== (project.portrait ? 720 : 1280) ||
    result.height !== (project.portrait ? 1280 : 720) ||
    result.samples.some((i) => i >= clip.frames) ||
    result.regions.some(
      ({ box: [x, y, r, b], seen }) =>
        x >= r ||
        y >= b ||
        r > result.width ||
        b > result.height ||
        seen.some((i) => !samples.has(i)),
    )
  ) {
    throw Error("Invalid visual inspection.");
  }
  return result;
}

export function inspectionSummary({ samples, motion, regions, ocr, width, height }) {
  const count = samples.length;
  const lines = [
    `Checked ${count} ${count === 1 ? "frame" : "frames"} locally at ${width} × ${height}.`,
  ];
  if (count > 1) {
    const peak = Math.max(...motion);
    const position = [
      "upper left",
      "upper middle",
      "upper right",
      "lower left",
      "lower middle",
      "lower right",
    ][motion.indexOf(peak)];
    lines.push(
      peak < 4
        ? "Little change between samples."
        : "Largest brightness change in the " + position + ".",
    );
  }
  if (!ocr) {
    lines.push("Text detection unavailable. Check Tesseract and its English language data.");
  } else if (!regions.length) {
    lines.push("No clear text detected in these samples.");
  } else {
    lines.push("Text areas in pixels from the top left");
    for (const {
      box: [x, y, r, b],
      filenameMatch,
      requestMatch,
    } of regions.slice(0, 5)) {
      const across = (x + r) / (2 * width),
        down = (y + b) / (2 * height);
      const area =
        (down < 1 / 3 ? "Upper" : down < 2 / 3 ? "Middle" : "Lower") +
        " " +
        (across < 1 / 3 ? "left" : across < 2 / 3 ? "center" : "right");
      const match = requestMatch
        ? " · matches request"
        : filenameMatch
          ? " · matches filename"
          : "";
      lines.push(`• ${area} · (${x}, ${y}) to (${r}, ${b})${match}`);
    }
  }
  return lines.join("\n");
}

// Resolve a reference to a title locally. A tiny copy of the same word on a
// prop or in a footer shouldn't be a reason to erase it from the entire frame.
export function inspectionContext(question, inspection) {
  const { regions, height } = inspection;
  const matches = regions.filter((r) => r.requestMatch);
  const byName = /\b(?:my|our|the) (?:full )?name\b/i.test(question);
  const title = regions.filter((r) => r.filenameMatch && r.box[3] - r.box[1] >= height * 0.06);
  const targets = byName ? title : matches;
  if (!targets.length) {
    return inspection;
  }
  return {
    ...inspection,
    regions: targets,
    target: byName ? "Prominent title matches source filename" : "Matches words in request",
  };
}
