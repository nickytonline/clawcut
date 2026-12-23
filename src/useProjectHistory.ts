import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand";
import { sessionId } from "./desktop-ipc";
import type { DesktopCommands } from "./desktop-ipc";
import type { Project } from "./model";
import type { ProjectStore } from "./project-store";

type Review = DesktopCommands["reviewOutcome"]["input"];

export function useProjectHistory(
  store: StoreApi<ProjectStore>,
  id: string | undefined,
  fail: (message: string) => void,
) {
  const canUndo = useStore(store, (state) => state.past.length > 0);
  const canRedo = useStore(store, (state) => state.future.length > 0);
  // Undo and redo restore the original objects. Keep chat IDs out of the project.
  const [agentEdits] = useState(() => new WeakMap<Project, string>());
  const client = useQueryClient();
  const mutationKey = ["reviewOutcome", id];
  const updatingHistory = useIsMutating({ mutationKey }) > 0;
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: (data: Review) => window.desktop.invoke("reviewOutcome", data),
    onSuccess: (_, data) => client.invalidateQueries({ queryKey: ["conversation", data.id] }),
    onError: () => fail("Could not save the review outcome to chat history."),
  });

  function record(request: string, outcome: Review["outcome"]) {
    mutate({ id: sessionId(id), request, outcome });
  }

  function recordEdit(request: string) {
    agentEdits.set(store.getState().project, request);
    record(request, "applied");
  }

  function restore(action: "undo" | "redo") {
    const state = store.getState();
    const target = state[action]();
    if (target) {
      const request = agentEdits.get(action === "undo" ? state.project : target);
      if (request) {
        record(request, action === "undo" ? "undone" : "applied");
      }
    }
    return target;
  }

  return { canUndo, canRedo, restore, record, recordEdit, updatingHistory };
}
