import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { apply, compile, empty, projectSchema, updateClip } from "./model";
import { parseBloodshotProject, BloodshotSchemaError } from "./bloodshot-adapter";
import {
  bloodshotFramesToClawcut,
  importBloodshotProject,
  renderAndUpdate,
  serializeBloodshotProject,
  syncFromBloodshot,
  syncToBloodshot,
} from "./bloodshot-sync";
import type { ProbeCatalog } from "./bloodshot-sync";

const fixtureRoot = join(import.meta.dirname, "../tests/fixtures/bloodshot/sample");

function readJson(name: string) {
  return JSON.parse(readFileSync(join(fixtureRoot, name), "utf8")) as unknown;
}

function cloneEdit(name: string) {
  return serializeBloodshotProject(parseBloodshotProject(readJson(name)));
}

const probes: ProbeCatalog = {
  shotA: {
    path: "media/shot-a.mp4",
    kind: "video",
    frames: 48,
    audio: true,
    width: 320,
    height: 180,
  },
  shotB: {
    path: "media/shot-b.mp4",
    kind: "video",
    frames: 48,
    audio: true,
    width: 320,
    height: 180,
  },
  overlay: {
    path: "media/overlay.mp4",
    kind: "video",
    frames: 24,
    audio: false,
    width: 320,
    height: 180,
  },
  hero: {
    path: "renders/hero-take.mp4",
    kind: "video",
    frames: 24,
    audio: false,
    width: 320,
    height: 180,
  },
  voice: {
    path: "media/voice.wav",
    kind: "audio",
    frames: 48,
    audio: true,
    width: 0,
    height: 0,
  },
  music: {
    path: "media/music.wav",
    kind: "audio",
    frames: 72,
    audio: true,
    width: 0,
    height: 0,
  },
  stem: {
    path: "media/stem.wav",
    kind: "audio",
    frames: 24,
    audio: true,
    width: 0,
    height: 0,
  },
};

const rerenderProbes: ProbeCatalog = {
  ...probes,
  shotA: {
    ...probes.shotA,
    path: "renders/shot-a-rerender.mp4",
  },
};

describe("Bloodshot v0.1 adapter", () => {
  it("ships the synthetic sample media used by the sync tests", () => {
    for (const relative of [
      "edit.json",
      "edit-overlap.json",
      "edit-rerender.json",
      "takes/hero.take.json",
      "media/shot-a.mp4",
      "media/shot-b.mp4",
      "media/overlay.mp4",
      "media/voice.wav",
      "media/music.wav",
      "media/stem.wav",
      "renders/hero-take.mp4",
      "renders/shot-a-rerender.mp4",
    ]) {
      expect(existsSync(join(fixtureRoot, relative))).toBe(true);
    }
  });

  it("parses the sample project and rejects other versions", () => {
    const project = parseBloodshotProject(readJson("edit.json"));
    expect(project.version).toBe(1);
    expect(project.rate).toMatchObject({ numerator: 24, denominator: 1 });
    expect(project.media.hero.kind).toBe("take");
    expect(project.media.hero.take?.schema).toBe("motion.take/1");
    expect(project.clips.map((clip) => clip.id)).toEqual([
      "first",
      "second",
      "heroTake",
      "voice1",
      "music1",
      "stem1",
    ]);
    expect(() =>
      parseBloodshotProject({ version: 0, size: [320, 180], rate: "24", media: {}, clips: [] }),
    ).toThrow(BloodshotSchemaError);
  });

  it("converts 24 fps Bloodshot frames onto Clawcut's 30 fps timebase", () => {
    const rate = parseBloodshotProject(readJson("edit.json")).rate;
    expect(bloodshotFramesToClawcut(24, rate)).toBe(30);
    expect(bloodshotFramesToClawcut(4, rate)).toBe(5);
    expect(bloodshotFramesToClawcut(20, rate)).toBe(25);
  });
});

describe("Bloodshot timeline sync", () => {
  it("imports multi-track audio with converted timing", () => {
    const result = importBloodshotProject(readJson("edit.json"), probes);
    const project = projectSchema.parse(result.project);
    expect(project.clips.filter((clip) => clip.track === "video").map((clip) => clip.id)).toEqual([
      "first",
      "second",
      "heroTake",
    ]);
    expect(project.clips.find((clip) => clip.id === "second")).toMatchObject({
      offset: 5,
      frames: 25,
    });
    expect(project.clips.find((clip) => clip.id === "voice1")).toMatchObject({
      track: "voice",
      start: 0,
      frames: 60,
    });
    expect(project.clips.find((clip) => clip.id === "music1")).toMatchObject({
      track: "music",
      start: 0,
      frames: 90,
    });
    expect(project.clips.find((clip) => clip.id === "stem1")).toMatchObject({
      track: "clipAudio",
      start: 15,
      frames: 30,
    });
    expect(compile(project).duration).toBe(85);
  });

  it("returns structured decisions for overlapping takes and keeps the primary picture track", () => {
    const result = importBloodshotProject(readJson("edit-overlap.json"), probes);
    expect(
      result.project.clips.filter((clip) => clip.track === "video").map((clip) => clip.id),
    ).toEqual(["first", "second"]);
    expect(result.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "overlap",
          bloodshotClipIds: expect.arrayContaining(["overlayTake", "first"]),
          choices: expect.arrayContaining(["Keep the Clawcut video cut"]),
        }),
      ]),
    );
    expect(result.project.clips.some((clip) => clip.id === "overlayTake")).toBe(false);
  });

  it("lets Clawcut win when an overlapping Bloodshot sync meets an existing cut", () => {
    const imported = importBloodshotProject(readJson("edit.json"), probes);
    const firstClip = imported.project.clips.find((clip) => clip.id === "first");
    if (!firstClip) {
      throw Error("Missing imported clip");
    }
    const trimmed = updateClip(imported.project, { ...firstClip, frames: 20 });
    const overlap = cloneEdit("edit-overlap.json");
    const source = cloneEdit("edit.json");
    overlap.media.hero = source.media.hero;
    overlap.clips.push({
      id: "heroTake",
      src: "hero",
      at: 44,
      in: 0,
      duration: 24,
      track: 0,
      clock: undefined,
      audio: false,
      video: true,
    });
    const synced = syncFromBloodshot(trimmed, overlap, probes, imported.snapshot);
    expect(synced.project.clips.find((clip) => clip.id === "first")?.frames).toBe(20);
    expect(
      synced.decisions.some(
        (decision) => decision.kind === "clawcut-wins" || decision.kind === "overlap",
      ),
    ).toBe(true);
  });

  it("applies Bloodshot trims and reorders when Clawcut is unchanged", () => {
    const imported = importBloodshotProject(readJson("edit.json"), probes);
    const trimmedDoc = cloneEdit("edit.json");
    const first = trimmedDoc.clips.find((clip) => clip.id === "first");
    const second = trimmedDoc.clips.find((clip) => clip.id === "second");
    const hero = trimmedDoc.clips.find((clip) => clip.id === "heroTake");
    if (!first || !second || !hero) {
      throw Error("Missing fixture clips");
    }
    first.in = 4;
    first.duration = 20;
    second.at = 20;
    hero.at = 40;
    const trimmed = syncFromBloodshot(imported.project, trimmedDoc, probes, imported.snapshot);
    expect(trimmed.project.clips.find((clip) => clip.id === "first")).toMatchObject({
      offset: 5,
      frames: 25,
    });

    const reordered = cloneEdit("edit.json");
    const movedFirst = reordered.clips.find((clip) => clip.id === "first");
    const movedSecond = reordered.clips.find((clip) => clip.id === "second");
    if (!movedFirst || !movedSecond) {
      throw Error("Missing fixture clips");
    }
    movedFirst.at = 20;
    movedSecond.at = 0;
    const moved = syncFromBloodshot(imported.project, reordered, probes, imported.snapshot);
    expect(
      moved.project.clips.filter((clip) => clip.track === "video").map((clip) => clip.id),
    ).toEqual(["second", "first", "heroTake"]);
  });

  it("writes Clawcut trims back to Bloodshot frames", () => {
    const imported = importBloodshotProject(readJson("edit.json"), probes);
    const trimmed = apply(imported.project, [{ op: "trim", id: "first", offset: 0, frames: 15 }]);
    const exported = syncToBloodshot(trimmed, readJson("edit.json"), imported.snapshot);
    expect(exported.clips.find((clip) => clip.id === "first")).toMatchObject({
      duration: 12,
      in: 0,
    });
    expect(serializeBloodshotProject(exported).version).toBe(1);
  });

  it("slots re-rendered media in place with the updated in and out points", () => {
    const imported = importBloodshotProject(readJson("edit.json"), probes);
    const updated = renderAndUpdate(
      imported.project,
      readJson("edit-rerender.json"),
      rerenderProbes,
      imported.snapshot,
    );
    const first = updated.project.clips.find((clip) => clip.id === "first");
    if (!first) {
      throw Error("Missing updated clip");
    }
    const asset = updated.project.assets.find((item) => item.id === first.asset);
    expect(first).toMatchObject({ offset: 3, frames: 28 });
    expect(asset?.name).toBe("shot-a-rerender.mp4");
    expect(updated.project.clips.find((clip) => clip.id === "second")?.asset).toBe("shotB");
    expect(projectSchema.parse(updated.project).clips).toHaveLength(imported.project.clips.length);
  });

  it("asks the agent when a file path matches more than one Clawcut clip", () => {
    const imported = importBloodshotProject(readJson("edit.json"), probes);
    const original = imported.project.clips.find((clip) => clip.id === "first");
    if (!original) {
      throw Error("Missing imported clip");
    }
    const duplicate = projectSchema.parse({
      ...imported.project,
      clips: [...imported.project.clips, { ...original, id: "firstCopy" }],
    });
    const unbound = {
      ...imported.snapshot,
      bindings: { clips: {}, media: imported.snapshot.bindings.media },
      project: duplicate,
    };
    const renamed = cloneEdit("edit.json");
    const renamedFirst = renamed.clips.find((clip) => clip.id === "first");
    if (!renamedFirst) {
      throw Error("Missing fixture clip");
    }
    renamedFirst.id = "shotA-take";
    const result = syncFromBloodshot(duplicate, renamed, probes, unbound);
    expect(result.decisions.some((decision) => decision.kind === "ambiguous-match")).toBe(true);
  });
});

it("does not treat an empty Clawcut project as a conflict", () => {
  const result = importBloodshotProject(readJson("edit.json"), probes, empty("Demo"));
  expect(result.project.clips.length).toBeGreaterThan(0);
});
