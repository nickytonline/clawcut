import { useMutation } from "@tanstack/react-query";
import { useMachine } from "@xstate/react";
import { openedProject } from "./project-files";
import type { Project } from "./model";
import { projectOperation } from "./project-operation";

const starter = openedProject.nullable();

export function useProjectBootstrap(
  isCurrent: () => boolean,
  open: (project: Project, id: string) => void,
  fail: (error: unknown) => void,
) {
  const desktop = window.desktop;
  const { mutateAsync: load } = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async () => starter.parse(await desktop.invoke("bootstrap")),
  });
  return useMachine(projectOperation, {
    input: desktop ? { load, isCurrent, open, fail } : undefined,
  });
}
