import { describe, expect, it } from "vite-plus/test";
import { apply, compile, context, noteFrame, projectSchema, split, time, addClip } from "./model";
import { sample } from "./sample";
describe("project operations", () => {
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
    expect(() =>
      apply(p, [{ op: "mute", id: "c0", muted: true, shell: "run" } as never]),
    ).toThrow();
    expect(() => apply(p, [{ op: "mute", id: "c99", muted: true }])).toThrow();
    expect(() => apply(p, [{ op: "trim", id: "c0", offset: 1, frames: 360 }])).toThrow();
    expect(() => addClip(p, p.assets[4], "voice", 1)).toThrow();
    p.assets[0].path = "../file.mp4";
    expect(() => projectSchema.parse(p)).toThrow();
  });
  it("omits media names, paths, project titles, cards and transcript text from prompts", () => {
    const p = sample();
    p.markers.push({ id: "phrase", text: "classified", at: 1, kind: "phrase" });
    const text = context(p, "What should change?", 0);
    expect(text).not.toMatch(/classified|Orbit|media\/|Dashboard/);
    expect(text).toContain(p.notes[0].text);
  });
});
