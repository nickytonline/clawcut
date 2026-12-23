import { useLocalCommand } from "./useLocalCommand";
import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import { sessionId } from "./desktop-ipc";
import { useEffect } from "react";
import { useMachine } from "@xstate/react";
import { pendingSave, projectSave, saveProject } from "./project-save";
import type { DesktopCommands } from "./desktop-ipc";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { Project } from "./model";

export function useProjectSave(
  id: string | undefined,
  project: Project,
  paused: boolean,
  fail: (message: string) => void,
) {
  const client = useQueryClient();
  const preference = useDeviceSettings((settings) => settings.autosave);
  const toggle = useMutation({
    mutationFn: async (enabled: boolean) =>
      z.literal(enabled).parse(await window.desktop.invoke("setAutosave", { enabled })),
    onSuccess: (enabled) => updateSettingsCache(client, { autosave: enabled }),
  });
  const { mutate: reportDirty } = useLocalCommand({
    mutationFn: (input: DesktopCommands["dirty"]["input"]) => window.desktop.invoke("dirty", input),
  });
  const { mutateAsync: write } = useLocalCommand({
    mutationFn: (input: DesktopCommands["save"]["input"]) => window.desktop.invoke("save", input),
  });
  const [state, send, actor] = useMachine(projectSave, {
    input: { id, saved: project, write, fail },
  });
  const { saved } = state.context;
  const saving = state.matches("writing");
  // Undo can return to the previous disk snapshot while a newer one is being written.
  const dirty = project !== saved || saving;
  useEffect(() => {
    if (id) {
      reportDirty({ id, value: dirty });
    }
  }, [id, dirty, reportDirty]);

  useEffect(() => {
    send({
      type: "SYNC",
      id,
      project,
      enabled: !!preference.data,
      paused: paused || toggle.isPending,
    });
  }, [id, project, preference.data, paused, toggle.isPending, send]);

  return {
    autosave: {
      checked: toggle.isPending ? toggle.variables : !!preference.data,
      disabled: preference.isPending || toggle.isPending,
      set: toggle.mutate,
      error: toggle.isError
        ? "Couldn’t change autosave. Try again."
        : preference.isError
          ? "Couldn’t load your autosave preference. Save manually or turn autosave on."
          : undefined,
    },
    dirty,
    saving,
    resetSave: (project: Project, id: string) => send({ type: "RESET", id, project }),
    getSaved: () => actor.getSnapshot().context.saved,
    save: (project: Project) => saveProject(actor, { id: sessionId(id), project }),
    pendingSave: () => pendingSave(actor),
  };
}
