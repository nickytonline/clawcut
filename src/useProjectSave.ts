import { sessionId } from "./desktop-ipc";
import { useEffect, useRef, useState } from "react";
import { useMachine } from "@xstate/react";
import { assign, setup } from "xstate";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { Project } from "./model";

const preferenceKey = ["autosave"];

type SaveEvent =
  | { type: "SCHEDULE"; project: Project; write: () => void }
  | { type: "FAILED"; project: Project }
  | { type: "PAUSE" | "DISABLE" | "WRITE" | "SAVED" };

// A failed snapshot stays blocked until a different edit, an explicit save,
// or disabling autosave. Pausing for an unrelated operation is not a retry.
const saveMachine = setup<{ failed?: Project; write?: () => void }, SaveEvent>({}).createMachine({
  context: {},
  initial: "idle",
  states: {
    idle: { entry: assign({ write: undefined }), on: { SCHEDULE: "waiting", WRITE: "writing" } },
    waiting: {
      entry: assign({
        write: ({ event }) => (event.type === "SCHEDULE" ? event.write : undefined),
      }),
      after: { 2000: { target: "writing", actions: ({ context }) => context.write?.() } },
      on: {
        SCHEDULE: { target: "waiting", reenter: true },
        PAUSE: "idle",
        DISABLE: "idle",
        WRITE: "writing",
      },
    },
    writing: {
      entry: assign({ write: undefined }),
      on: {
        SAVED: "idle",
        FAILED: { target: "failed", actions: assign({ failed: ({ event }) => event.project }) },
      },
    },
    failed: {
      exit: assign({ failed: undefined }),
      on: {
        SCHEDULE: {
          guard: ({ context, event }) => context.failed !== event.project,
          target: "waiting",
        },
        WRITE: "writing",
        DISABLE: "idle",
      },
    },
  },
});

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
  const { mutateAsync: write } = useMutation({
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (snapshot: Project) => {
      await window.desktop.invoke("save", { id: sessionId(id), project: snapshot });
      return snapshot;
    },
    onSuccess: (snapshot) => {
      setSaved(snapshot);
      send({ type: "SAVED" });
    },
    onError: (_error, snapshot) => send({ type: "FAILED", project: snapshot }),
  });
  const [state, send, actor] = useMachine(saveMachine);
  const saving = state.matches("writing");
  async function save(snapshot: Project) {
    if (!actor.getSnapshot().can({ type: "WRITE" })) {
      throw Error("A save is already in progress.");
    }
    send({ type: "WRITE" });
    return write(snapshot);
  }
  // Undo can return to the previous disk snapshot while a newer one is being written.
  const dirty = project !== saved || saving;
  useEffect(() => {
    if (id) {
      void window.desktop.invoke("dirty", { id, value: dirty });
    }
  }, [id, dirty]);

  useEffect(() => {
    if (!id || !preference.data || project === saved) {
      send({ type: "DISABLE" });
    } else if (paused || toggle.isPending || saving) {
      send({ type: "PAUSE" });
    } else {
      send({
        type: "SCHEDULE",
        project,
        write: () => {
          active.current = write(project)
            .catch((error: unknown) => {
              fail("Autosave failed. " + (error instanceof Error ? error.message : String(error)));
              return saved;
            })
            .finally(() => {
              active.current = null;
            });
        },
      });
    }
  }, [id, preference.data, paused, toggle.isPending, saving, project, saved, send, write, fail]);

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
    saving,
    save,
    pendingSave: () => active.current,
  };
}
