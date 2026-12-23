import { useMachine } from "@xstate/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { sessionId } from "./desktop-ipc";
import { assetSchema, projectSchema } from "./model";
import type { Clip, Project } from "./model";
import { fileOperations, openedProject, importAssets } from "./project-files";
import type { FileAction } from "./project-files";
import { operationLabels, projectOperation } from "./project-operation";
import { useProjectSave } from "./useProjectSave";

type Files = {
  id?: string;
  project: Project;
  exporting: boolean;
  isCurrent: () => boolean;
  open: (project: Project, id: string) => void;
  edit: (project: Project) => void;
  onSaved: () => void;
  fail: (message: string) => void;
};

export function useProjectFiles({
  id,
  project,
  exporting,
  isCurrent,
  open,
  edit,
  onSaved,
  fail,
}: Files) {
  const [operation, transition, operations] = useMachine(projectOperation);
  const busy = operationLabels[operation.value];
  const streams = operation.matches("choosingStream") ? operation.context.streams : undefined;
  const external = useQuery({
    queryKey: ["changed", id],
    enabled: Boolean(id),
    refetchInterval: 3000,
    retry: false,
    queryFn: async () =>
      z.boolean().parse(await window.desktop.invoke("changed", { id: sessionId(id) })),
  });
  const { saved, pendingSave, save, ...persistence } = useProjectSave(
    id,
    project,
    !!busy || !!external.data,
    fail,
  );

  const picker = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (action: "new" | "open") =>
      openedProject.nullable().parse(await window.desktop.invoke(action)),
  });
  const reload = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (id: string) =>
      projectSchema.parse(await window.desktop.invoke("reload", { id })),
  });
  const importMedia = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (one: boolean) =>
      z.array(assetSchema).parse(await window.desktop.invoke("import", { id: sessionId(id), one })),
  });
  const beforeNew = useMutation({
    networkMode: "always",
    mutationFn: async (id: string) =>
      z
        .enum(["save", "discard", "cancel"])
        .parse(await window.desktop.invoke("beforeNewProject", { id })),
  });

  async function confirmNew(currentId: string) {
    transition({ type: "CONFIRM_NEW" });
    const choice = await beforeNew.mutateAsync(currentId);
    if (choice === "cancel" || !isCurrent()) {
      return false;
    }
    if (choice === "save") {
      transition({ type: "SAVE_FIRST" });
      await save(project);
      if (!isCurrent()) {
        return false;
      }
    }
    transition({ type: "CONTINUE" });
    // Discard only takes effect when the picker actually returns a project.
    return true;
  }

  async function runFileCommand(action: FileAction, target?: Clip) {
    const start = { type: fileOperations[action] };
    if (!operations.getSnapshot().can(start)) {
      return;
    }
    if (exporting && start.type === "OPEN") {
      throw Error("Wait for the export to finish");
    }
    // Acquire the operation synchronously, before a mutation can yield to another command.
    transition(start);
    try {
      const writing = pendingSave();
      const onDisk = writing ? await writing : saved;
      if (
        (action === "open" || action === "reload") &&
        project !== onDisk &&
        !confirm("Discard unsaved changes?")
      ) {
        return;
      }
      switch (action) {
        case "new":
        case "open": {
          if (action === "new" && id && project !== onDisk && !(await confirmNew(id))) {
            return;
          }
          const result = await picker.mutateAsync(action);
          if (result) {
            open(result.project, result.id);
          }
          break;
        }
        case "reload": {
          const currentId = sessionId(id);
          open(await reload.mutateAsync(currentId), currentId);
          void external.refetch();
          break;
        }
        case "save":
          if (!writing || project !== onDisk) {
            await save(project);
          }
          onSaved();
          break;
        case "import":
        case "replace": {
          const assets = await importMedia.mutateAsync(action === "replace");
          if (assets.length) {
            if (!isCurrent()) {
              throw Error("Project changed. Import the media again.");
            }
            edit(importAssets(project, assets, action === "replace" ? target : undefined));
          }
          break;
        }
      }
    } finally {
      transition({ type: "FINISH" });
    }
  }
  return {
    ...persistence,
    save,
    pendingSave,
    external,
    busy,
    streams,
    operations,
    transition,
    runFileCommand,
  };
}
