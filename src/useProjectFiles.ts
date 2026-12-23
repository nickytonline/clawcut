import { useMachine, useSelector } from "@xstate/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { z } from "zod";
import type { DesktopCommands } from "./desktop-ipc";
import { sessionId } from "./desktop-ipc";
import { assetSchema, projectSchema } from "./model";
import type { Clip, Project } from "./model";
import { fileOperations, openedProject } from "./project-files";
import type { FileAction } from "./project-files";
import { operationLabels, projectOperation, switchProjectFolder } from "./project-operation";
import { useProjectBootstrap } from "./useProjectBootstrap";
import { useProjectSave } from "./useProjectSave";
import { useAudioStatus } from "./useAudioCommands";

type FolderCommand = DesktopCommands["openProjectPath"]["input"] & { action: "open" | "create" };

type Files = {
  id?: string;
  project: Project;
  exporting: boolean;
  isCurrent: () => boolean;
  open: (project: Project, id: string) => void;
  edit: (project: Project) => void;
  onSaved: () => void;
  fail: (error: unknown) => void;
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
  useProjectBootstrap(operations, open, fail);
  const { streams, busy: audioBusy } = useAudioStatus(operation.children.audio);
  const fileBusy = useSelector(operation.children.file, (snapshot) => {
    if (!snapshot) {
      return undefined;
    }
    const kind = fileOperations[snapshot.context.action];
    if (snapshot.matches("saving") || kind === "SAVE") {
      return "Saving…";
    }
    return kind === "IMPORT" ? "Preparing media…" : "Opening…";
  });
  const busy = audioBusy ?? fileBusy ?? operationLabels[operation.value];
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

  const folder = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async ({ action, ...input }: FolderCommand) =>
      openedProject.parse(
        await window.desktop.invoke(
          action === "open" ? "openProjectPath" : "createProjectPath",
          input,
        ),
      ),
  });
  function switchByPath(path: string, action: "open" | "create", request: string) {
    return switchProjectFolder(operations, {
      dirty: persistence.dirty || !!pendingSave(),
      exporting,
      isCurrent,
      load: () => folder.mutateAsync({ id: sessionId(id), action, path, request }),
      // Install the new MCP listener before acknowledging the project switch.
      install: (result) => flushSync(() => open(result.project, result.id)),
    });
  }

  const picker = useMutation({
    gcTime: 0,
    mutationFn: async (action: "new" | "open") =>
      openedProject.nullable().parse(await window.desktop.invoke(action)),
  });
  const reload = useMutation({
    gcTime: 0,
    mutationFn: async (id: string) =>
      projectSchema.parse(await window.desktop.invoke("reload", { id })),
  });
  const importMedia = useMutation({
    gcTime: 0,
    mutationFn: async (one: boolean) =>
      z.array(assetSchema).parse(await window.desktop.invoke("import", { id: sessionId(id), one })),
  });
  const beforeNew = useMutation({
    mutationFn: async (id: string) =>
      z
        .enum(["save", "discard", "cancel"])
        .parse(await window.desktop.invoke("beforeNewProject", { id })),
  });

  function runFileCommand(action: FileAction, target?: Clip) {
    transition({
      type: "FILE_COMMAND",
      input: {
        action,
        target,
        id,
        project,
        exporting,
        saved,
        writing: pendingSave(),
        isCurrent,
        confirmNew: beforeNew.mutateAsync,
        confirmDiscard: () => confirm("Discard unsaved changes?"),
        save,
        onSaved,
        load: async (command) => {
          if (command === "reload") {
            const currentId = sessionId(id);
            return { id: currentId, project: await reload.mutateAsync(currentId) };
          }
          return picker.mutateAsync(command);
        },
        open: (next, key) => {
          open(next, key);
          if (action === "reload") {
            void external.refetch();
          }
        },
        importMedia: importMedia.mutateAsync,
        edit,
        fail,
      },
    });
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
    switchByPath,
  };
}
