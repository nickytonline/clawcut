import { createStore } from "zustand/vanilla";
import { mediaJob } from "./model";
import type { MediaJob, Project, Reply, EditorReply } from "./model";

type Proposal = {
  request: string;
  revision: string;
  extraction?: EditorReply["extraction"];
  command?: EditorReply["command"];
  p: Project;
  next: Project;
  edits: Reply["edits"];
  composition?: EditorReply["composition"];
  image?: EditorReply["image"];
  globalAsset?: EditorReply["globalAsset"];
  animation?: EditorReply["animation"];
};
type Review = {
  request?: string;
  job?: MediaJob;
  proposal?: Proposal;
  previewing: boolean;
};

// A desktop session permits a single agent turn and one media job per turn.
export function createMediaStore() {
  const store = createStore<Review>(() => ({ previewing: false }));
  return Object.assign(store, {
    reset(request?: string) {
      store.setState({ request, previewing: false }, true);
    },
    receive(session: string, value: unknown) {
      const event = mediaJob.safeParse(value);
      const { request, job } = store.getState();
      if (!event.success || session !== event.data.session || request !== event.data.request) {
        return;
      }
      if (job && (job.job !== event.data.job || job.phase !== "running")) {
        return;
      }
      store.setState({ job: event.data });
    },
    finish(request: string, proposal?: Proposal) {
      if (store.getState().request === request) {
        store.setState({ request: undefined, job: undefined, proposal });
      }
    },
  });
}
export type MediaStore = ReturnType<typeof createMediaStore>;
