import { useLocalCommand } from "./useLocalCommand";
import { useQueryClient } from "@tanstack/react-query";
import { useSelector } from "@xstate/react";
import { useState } from "react";
import type { ActorRefFrom } from "xstate";
import type { audioOperation } from "./audio-operation";
import type { DesktopCommands } from "./desktop-ipc";
import { assetSchema, projectSchema, unlink } from "./model";
import type { Project } from "./model";
import type { projectOperation } from "./project-operation";

const streamCount = assetSchema.shape.audioStreams.unwrap();

export function useAudioStatus(actor?: ActorRefFrom<typeof audioOperation>) {
  const state = useSelector(actor, (snapshot) => snapshot);
  const streams =
    actor && state?.matches("choosing")
      ? {
          count: state.context.count,
          batch: state.context.clipIds.length > 1,
          choose: (stream: number) => actor.send({ type: "CHOOSE", stream }),
          cancel: () => actor.send({ type: "CANCEL" }),
        }
      : undefined;
  return {
    streams,
    busy: state?.matches("extracting") ? "Extracting audio…" : streams ? "" : undefined,
  };
}

type Commands = {
  operations: ActorRefFrom<typeof projectOperation>;
  id?: string;
  project: Project;
  revision: string;
  isCurrent: () => boolean;
  reviewing: boolean;
  stop: () => void;
  show: (dialog: string) => void;
  edit: (next: Project, fromImport?: boolean) => boolean;
  clearBatch: () => void;
  fail: (error: unknown) => void;
};

export function useAudioCommands({
  operations,
  id,
  project,
  revision,
  isCurrent,
  reviewing,
  stop,
  show,
  edit,
  clearBatch,
  fail,
}: Commands) {
  const client = useQueryClient();
  const [notice, notify] = useState("");
  const { mutateAsync } = useLocalCommand({
    mutationFn: async (request: DesktopCommands["extractAudio"]["input"]) =>
      projectSchema.parse(await window.desktop.invoke("extractAudio", request)),
  });

  function extract(clipIds: Array<string>) {
    if (reviewing || !operations.getSnapshot().matches("idle")) {
      return;
    }
    if (!id || !window.desktop) {
      show(window.desktop ? "folder" : "desktop");
      return;
    }
    stop();
    fail("");
    notify("");
    show("");
    operations.send({
      type: "EXTRACT_AUDIO",
      input: {
        project,
        clipIds,
        isCurrent,
        notify,
        fail,
        probe: () =>
          client.fetchQuery({
            queryKey: ["audioStreams", id, revision, clipIds],
            gcTime: 0,
            retry: false,
            queryFn: async () =>
              streamCount.parse(
                await window.desktop.invoke("audioStreams", { id, project, input: { clipIds } }),
              ),
          }),
        extract: (input) => mutateAsync({ id, project, input }),
        edit: (next) => {
          if (!edit(next, true)) {
            return false;
          }
          clearBatch();
          return true;
        },
      },
    });
  }

  return {
    extract,
    unlink: (clipId: string) => edit(unlink(project, clipId)),
    notice,
    dismiss: () => notify(""),
  };
}
