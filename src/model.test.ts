import { describe, expect, it } from "vite-plus/test";
import {
  apply,
  compile,
  context,
  noteFrame,
  projectSchema,
  assetSchema,
  split,
  time,
  addClip,
  addCard,
  empty,
  saveCard,
  cardDurationWarning,
  matchingCard,
  systemCardStyle,
  projectAssets,
  moveToGlobal,
  releaseUnusedSources,
  removeAssets,
  renameAsset,
  removeClips,
} from "./model";
import { sample } from "./sample";
it("rejects malformed or mismatched media paths without throwing during safeParse", () => {
  const asset = sample().assets[0];
  for (const path of [
    "",
    "missing-directory.mp4",
    "media/other.mp4",
    "media/" + asset.id + "x.mp4",
  ]) {
    expect(assetSchema.safeParse({ ...asset, path }).success).toBe(false);
  }
  expect(assetSchema.safeParse(asset).success).toBe(true);
});

describe("linked title cards", () => {
  const title = {
    id: "intro",
    kind: "card",
    name: "Intro",
    card: "Intro",
    subtitle: "Subtitle",
    frames: 90,
    cardStyle: systemCardStyle,
    fade: true,
  } as const;
  const project = { ...empty("Cards"), cards: [title] };
  const placed = addClip(project, title, "video", 0, "first");
  const twice = apply(placed, [{ op: "place", asset: title.id, track: "video" }]);

  it("stores one common source ID and propagates updates without losing placement edits", () => {
    const manifest = JSON.stringify(twice);
    const p = projectSchema.parse(JSON.parse(manifest));
    expect(p.clips.map((c) => c.asset)).toEqual(["intro", "intro"]);
    const first = p.clips[0];
    first.frames = 45;
    first.layout = "inset";
    const revised = { ...title, card: "New", subtitle: undefined, fade: false };
    const changed = saveCard(p, { ...revised, frames: 45 }, first);
    expect(changed.cards).toEqual([revised]);
    expect(changed.clips.map((c) => c.frames)).toEqual([45, 90]);
    expect(changed.clips.every((c) => c.card === "New" && !c.subtitle && !c.fade)).toBe(true);
    expect(changed.clips[0].layout).toBe("inset");
    const resized = saveCard(changed, { ...revised, frames: 120 });
    expect(resized.clips.map((c) => c.frames)).toEqual([45, 120]);
    expect(split(resized, first.id, 25).clips.every((c) => c.asset === title.id)).toBe(true);
    expect(p.clips[0].card).toBe("Intro");
  });

  it("warns only for changed timeline durations, counting affected placements", () => {
    const shorter = { ...title, frames: 60 };
    expect(cardDurationWarning(project, saveCard(project, shorter))).toBeUndefined();
    expect(
      cardDurationWarning(twice, saveCard(twice, { ...title, card: "New", fade: false })),
    ).toBeUndefined();
    expect(cardDurationWarning(twice, saveCard(twice, shorter))).toContain(
      "60 frames (2 s) shorter",
    );
    const separate = saveCard(twice, { ...shorter, id: "new" }, twice.clips[0]);
    expect(cardDurationWarning(twice, separate)).toContain("30 frames (1 s) shorter");
    const cut = { op: "split", id: "first", at: 25 } as const;
    expect(cardDurationWarning(twice, apply(twice, [cut]), [cut])).toBeUndefined();
  });

  it("forks only the selected placement and preserves inline titles on removal", () => {
    const fork = { ...title, id: "fork", card: "Alternate" };
    const next = projectSchema.parse(saveCard(twice, fork, twice.clips[0]));
    expect(next.cards).toEqual([title, fork]);
    expect(next.clips.map((c) => c.asset)).toEqual(["fork", "intro"]);
    const removed = projectSchema.parse(removeAssets(next, new Set(["fork"])));
    expect(removed.clips.map((c) => c.asset)).toEqual([undefined, "intro"]);
    expect(removed.clips[0].card).toBe("Alternate");
    expect(projectSchema.safeParse({ ...next, cards: [title] }).success).toBe(false);
    expect(
      projectSchema.safeParse({
        ...sample(),
        clips: next.clips.map((c) => ({ ...c, asset: "a0" })),
      }).success,
    ).toBe(false);
  });

  it("keeps legacy titles independent unless explicitly linked to a unique match", () => {
    const legacy = projectSchema.parse({
      ...placed,
      clips: [{ ...placed.clips[0], asset: undefined }],
    });
    const clip = legacy.clips[0];
    expect(clip.asset).toBeUndefined();
    expect(matchingCard(legacy, clip)?.id).toBe("intro");
    expect(
      matchingCard({ ...legacy, cards: [title, { ...title, id: "other" }] }, clip),
    ).toBeUndefined();
    expect(matchingCard(legacy, { ...clip, subtitle: "Other" })).toBeUndefined();
    expect(saveCard(legacy, title, clip).clips[0].asset).toBe(title.id);
  });

  it("keeps a targeted retitle scoped to one placement", () => {
    const change = { op: "retitle", id: "first", text: "Changed" } as const;
    expect(apply(placed, [change]).cards?.[0].card).toBe("Changed");
    const next = apply(twice, [change]);
    expect(next.clips.map((c) => c.card)).toEqual(["Changed", "Intro"]);
    expect(next.clips[0].asset).toBe(next.cards?.[1].id);
    expect(next.cards?.[0]).toEqual(title);
  });
});

describe("project operations", () => {
  it("changes only the output dimensions for each export resolution", () => {
    for (const portrait of [false, true]) {
      const project = { ...sample(), portrait };
      const preview = compile(project);
      expect(compile(project, "1080p")).toEqual(preview);
      expect(preview).toMatchObject(
        portrait ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 },
      );
      for (const [resolution, width, height] of [
        ["1440p", 2560, 1440],
        ["4K", 3840, 2160],
      ] as const) {
        expect(compile(project, resolution)).toEqual({
          ...preview,
          width: portrait ? height : width,
          height: portrait ? width : height,
        });
      }
    }
  });
  it("round-trips friendly names without changing the render plan or losing the source name", () => {
    const p = sample();
    const first = p.assets[0];
    const renamed = renameAsset(renameAsset(first, "Intro"), "  Welcome  ");
    const manifest = JSON.stringify({ ...p, assets: [renamed, ...p.assets.slice(1)] });
    const next = projectSchema.parse(JSON.parse(manifest));
    expect(next.assets[0]).toEqual({ ...first, name: "Welcome", originalName: first.name });
    expect(compile(next)).toEqual(compile(p));
    expect(() => renameAsset(first, "  ")).toThrow();
    expect(() => renameAsset(first, "x".repeat(256))).toThrow();
  });
  it("keeps moved sources only as long as their timeline clips need them", () => {
    const p = sample();
    const moved = projectSchema.parse(moveToGlobal(p, "a0"));
    expect(projectAssets(moved)).toEqual(p.assets.slice(1));
    expect(compile(moved)).toEqual(compile(p));
    const unused = removeClips(moved, new Set(["c0"]));
    expect(releaseUnusedSources(unused).assets).toEqual(p.assets.slice(1));
    expect(moveToGlobal(removeClips(p, new Set(["c0"])), "a0").assets).toEqual(p.assets.slice(1));
  });
  it("removes all uses of one asset by ID and keeps pinned notes at their previous times", () => {
    const p = sample();
    p.assets[0].name = p.assets[1].name;
    p.notes[0].clip = "c1";
    p.notes[1].clip = "c2";
    const repeated = addClip(p, p.assets[1], "video");
    const next = projectSchema.parse(removeAssets(repeated, new Set(["a1"])));
    expect(next.assets.map((a) => a.id)).toEqual(["a0", "a2", "a3", "a4", "a5"]);
    expect(next.clips.map((c) => c.id)).toEqual(["c0", "c2", "c3", "c4", "c5"]);
    expect(next.notes[0].clip).toBeUndefined();
    expect(next.notes[0].at).toBe(360);
    expect(next.notes[1].clip).toBe("c2");
    expect(noteFrame(next, next.notes[1])).toBe(360);
    expect(repeated.clips).toHaveLength(7);
    expect(repeated.notes[0].clip).toBe("c1");
  });
  it("removes matching audio from both tracks without shifting other clips", () => {
    const p = sample();
    p.clips[5].start = 30;
    const next = removeAssets(addClip(p, p.assets[4], "music"), new Set(["a4"]));
    expect(next.clips).toEqual(p.clips.filter((c) => c.id !== "c4"));
  });
  it("keeps media after deleting one clip and lets unused media be removed separately", () => {
    const p = sample();
    const next = removeClips(p, new Set(["c0"]));
    expect(next.assets).toEqual(p.assets);
    expect(removeAssets(next, new Set(["a0"]))).toEqual({ ...next, assets: p.assets.slice(1) });
  });
  it("removes all media together while keeping cards, markers and original note times", () => {
    const p = addCard(sample(), "End", "end");
    const card = p.clips.at(-1)!;
    p.notes[0].clip = "c2";
    p.notes[1].clip = card.id;
    const next = projectSchema.parse(removeAssets(p, new Set(p.assets.map((asset) => asset.id))));
    expect(next.assets).toEqual([]);
    expect(next.clips).toEqual([card]);
    expect(next.markers).toEqual(p.markers);
    expect(next.notes[0].clip).toBeUndefined();
    expect(next.notes[0].at).toBe(noteFrame(p, p.notes[0]));
    expect(next.notes[1]).toEqual(p.notes[1]);
  });
  it("keeps a split frame exact and source aligned", () => {
    const p = sample(),
      next = split(p, "c0", 132);
    expect(compile(next).duration).toBe(compile(p).duration);
    expect(next.clips[1]).toMatchObject({ frames: 228, offset: 132 });
    expect(time(108_001)).toBe("01:00:00:01");
    expect(() => split(p, "c0", 360)).toThrow();
  });
  it("compiles a reviewed agent edit and preserves the previous snapshot", () => {
    const p = sample();
    const edited = apply(p, [
      { op: "trim", id: "c0", offset: 30, frames: 330 },
      { op: "note", id: "n1", status: "addressed" },
    ]);
    expect(compile(edited).duration).toBe(1050);
    expect(compile(edited).clips[1].start).toBe(330);
    expect(edited.notes[0].status).toBe("addressed");
    expect(p).toEqual(sample());
  });
  it("keeps notes attached when reordering clips", () => {
    const p = apply(sample(), [{ op: "move", id: "c0", index: 2 }]);
    expect(noteFrame(p, { ...p.notes[0], clip: "c0" })).toBe(540);
  });
  it("rejects arbitrary tools, unknown targets, expansion, invalid media and overlapping audio", () => {
    const p = sample();
    const invalidEdit = { op: "mute", id: "c0", muted: true, shell: "run" } as const;
    expect(() => apply(p, [invalidEdit])).toThrow();
    expect(() => apply(p, [{ op: "mute", id: "c99", muted: true }])).toThrow();
    expect(() => apply(p, [{ op: "trim", id: "c0", offset: 1, frames: 360 }])).toThrow();
    expect(() => addClip(p, p.assets[4], "voice", 1)).toThrow();
    p.assets[0].path = "../file.mp4";
    expect(() => projectSchema.parse(p)).toThrow();
  });
  it("omits media names, paths, project titles, cards and transcript text from prompts", () => {
    const p = apply(sample(), [
      { op: "card", text: "Private title", frames: 90, position: "start" },
    ]);
    expect(p.clips[0].card).toBe("Private title");
    p.markers.push({ id: "phrase", text: "classified", at: 1, kind: "phrase" });
    const text = context(p, "What should change?", 0);
    expect(text).not.toMatch(/classified|Orbit|media\/|Dashboard|Private title/);
    expect(text).toContain(p.notes[0].text);
  });
});
