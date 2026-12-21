import { createStore } from "zustand/vanilla";
import { uid } from "./model";
import type { Project } from "./model";

const historyLimit = 80;

export type ProjectStore = {
  revision: string;
  project: Project;
  past: Array<Project>;
  future: Array<Project>;
  edit: (project: Project) => void;
  undo: () => Project | undefined;
  redo: () => Project | undefined;
  reset: (project: Project) => void;
};

export function createProjectStore(project: Project) {
  return createStore<ProjectStore>((set, get) => ({
    revision: uid(),
    project,
    past: [],
    future: [],
    edit: (next) =>
      set((state) => ({
        revision: uid(),
        project: next,
        past: [...state.past.slice(-(historyLimit - 1)), state.project],
        future: [],
      })),
    undo: () => {
      const state = get();
      const project = state.past.at(-1);
      if (!project) {
        return undefined;
      }
      set({
        revision: uid(),
        project,
        past: state.past.slice(0, -1),
        future: [...state.future, state.project],
      });
      return project;
    },
    redo: () => {
      const state = get();
      const project = state.future.at(-1);
      if (!project) {
        return undefined;
      }
      set({
        revision: uid(),
        project,
        past: [...state.past.slice(-(historyLimit - 1)), state.project],
        future: state.future.slice(0, -1),
      });
      return project;
    },
    reset: (project) => set({ revision: uid(), project, past: [], future: [] }),
  }));
}
