import { z } from "zod";
import { projectSchema } from "./model";
import type { Asset, Clip, Project } from "./model";

export const fileOperations = {
  new: "OPEN",
  open: "OPEN",
  reload: "OPEN",
  save: "SAVE",
  import: "IMPORT",
  replace: "IMPORT",
} as const;
export type FileAction = keyof typeof fileOperations;

export function isFileAction(action: string): action is FileAction {
  return Object.hasOwn(fileOperations, action);
}

export const openedProject = z.object({ id: z.string().min(1), project: projectSchema });

export function importAssets(project: Project, assets: Array<Asset>, target?: Clip): Project {
  if (!assets.length) {
    return project;
  }
  if (!target) {
    return { ...project, assets: [...project.assets, ...assets] };
  }
  const asset = assets[0];
  const offset = asset.kind === "image" ? 0 : Math.min(target.offset, asset.frames - 1);
  const frames =
    asset.kind === "image" ? target.frames : Math.min(asset.frames - offset, target.frames);
  return {
    ...project,
    assets: [...project.assets, asset],
    clips: project.clips.map((clip) =>
      clip.id === target.id
        ? { ...clip, asset: asset.id, offset, frames, openingHold: undefined }
        : clip,
    ),
  };
}
