import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { Project } from "./model";

const preferenceKey = ["autosave"];

export function useProjectSave(
  id: string | undefined,
  project: Project,
  paused: boolean,
  fail: (message: string) => void,
) {
  const client = useQueryClient();
  const preference = useQuery({
    queryKey: preferenceKey,
    enabled: !!window.desktop,
    networkMode: "always",
    staleTime: Infinity,
    retry: false,
    queryFn: async () =>
      z
        .object({ autosave: z.boolean().default(true) })
        .parse(await window.desktop.invoke("settings")).autosave,
  });
  const toggle = useMutation({
    networkMode: "always",
    mutationFn: async (enabled: boolean) =>
      z.literal(enabled).parse(await window.desktop.invoke("setAutosave", { enabled })),
    onSuccess: (enabled) => client.setQueryData(preferenceKey, enabled),
  });
  const [saved, setSaved] = useState(project);
  const active = useRef<Promise<Project> | null>(null);
  const {
    mutateAsync: save,
    isPending,
    isError,
    variables,
    reset,
  } = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (snapshot: Project) => {
      await window.desktop.invoke("save", { id, project: snapshot });
      return snapshot;
    },
    onSuccess: setSaved,
  });
  // Undo can return to the previous disk snapshot while a newer one is being written.
  const dirty = project !== saved || isPending;
  useEffect(() => {
    if (id) {
      void window.desktop.invoke("dirty", { id, value: dirty });
    }
  }, [id, dirty]);

  const enabled = preference.data && !toggle.isPending;
  useEffect(() => {
    // Don't retry a failed write on a timer. A new edit or re-enabling autosave can retry.
    if (isError && (variables !== project || !preference.data)) {
      reset();
    }
    if (!id || !enabled || paused || isPending || project === saved || isError) {
      return;
    }
    const timer = setTimeout(() => {
      active.current = save(project)
        .catch((error: unknown) => {
          fail("Autosave failed. " + (error instanceof Error ? error.message : String(error)));
          return saved;
        })
        .finally(() => {
          active.current = null;
        });
    }, 2000);
    return () => clearTimeout(timer);
  }, [
    id,
    enabled,
    paused,
    isPending,
    project,
    saved,
    isError,
    variables,
    preference.data,
    reset,
    save,
    fail,
  ]);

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
    saved,
    setSaved,
    dirty,
    saving: isPending,
    save,
    pendingSave: () => active.current,
  };
}
