import { useEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ActorRefFrom } from "xstate";
import { z } from "zod";
import { projectSchema } from "./model";
import type { Project } from "./model";
import type { projectOperation } from "./project-operation";

const starter = z.object({ id: z.string(), project: projectSchema }).nullable();

export function useProjectBootstrap(
  operations: ActorRefFrom<typeof projectOperation>,
  open: (project: Project, id: string) => void,
  onError: (error: unknown) => void,
) {
  const desktop = window.desktop;
  const started = useRef(false);
  // Opening the starter can create a project and launch its desktop session.
  // It must run once per editor, including when Strict Mode replays effects.
  const { mutate } = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => starter.parse(await desktop.invoke("bootstrap")),
    onSuccess: (result) => {
      if (result) {
        open(result.project, result.id);
      }
    },
    onError,
    onSettled: () => operations.send({ type: "FINISH" }),
  });

  useEffect(() => {
    if (!desktop || started.current || !operations.getSnapshot().can({ type: "OPEN" })) {
      return;
    }
    started.current = true;
    operations.send({ type: "OPEN" });
    mutate();
  }, [desktop, operations, mutate]);
}
