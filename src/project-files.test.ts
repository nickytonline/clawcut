import { expect, it } from "vite-plus/test";
import { importAssets, isFileAction } from "./project-files";
import { sample } from "./sample";

it("only recognizes project file commands", () => {
  expect(isFileAction("replace")).toBe(true);
  expect(isFileAction("settings")).toBe(false);
  expect(isFileAction("toString")).toBe(false);
  expect(isFileAction("unknown")).toBe(false);
});

it("clamps a replacement to the available footage without changing other clips", () => {
  const project = sample();
  const original = project.clips[0];
  const target = { ...original, offset: 40, frames: 100, openingHold: 4 };
  project.clips[0] = target;
  const replacement = { ...project.assets[0], id: "replacement", frames: 30 };
  const next = importAssets(project, [replacement], target);
  expect(next.clips[0]).toMatchObject({
    asset: replacement.id,
    offset: 29,
    frames: 1,
    openingHold: undefined,
  });
  expect(next.clips[1]).toBe(project.clips[1]);
  expect(project.clips[0].asset).toBe(original.asset);
  expect(importAssets(project, [], target)).toBe(project);
});
