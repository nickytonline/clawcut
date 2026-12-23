import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import { sessionId } from "./desktop-ipc";
import { useMachine } from "@xstate/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { setup } from "xstate";
import { z } from "zod";
import { defaultExportResolution, reportSchema } from "./model";
import type { ExportOptions, ExportResolution, Project } from "./model";

// The dialog and MCP share a single export slot. Saving a preference keeps
// the slot until the response can say whether the default actually changed.
type ExportEvent = {
  type: "CONFIGURE" | "CLOSE" | "START" | "RESET" | "CANCEL" | "FAIL" | "REMEMBER" | "DONE";
};
export const videoExport = setup<Record<string, never>, ExportEvent>({}).createMachine({
  context: {},
  initial: "available",
  states: {
    available: {
      initial: "idle",
      states: {
        idle: {},
        exported: { after: { 3000: "idle" } },
        failed: {},
      },
      on: { CONFIGURE: "configuring", START: "rendering", RESET: ".idle" },
    },
    configuring: { on: { START: "rendering", CLOSE: "available", RESET: "available" } },
    rendering: {
      tags: "busy",
      on: {
        CANCEL: "available",
        FAIL: "available.failed",
        REMEMBER: "remembering",
        DONE: "available.exported",
      },
    },
    remembering: { tags: "busy", on: { DONE: "available.exported" } },
  },
});

type Request = {
  options: ExportOptions;
  remember: boolean;
  mcp?: { request: string; revision: string };
};

export function useVideoExport(
  id: string | undefined,
  project: Project,
  fail: (message: string) => void,
  resetHistory: (index: number) => void,
) {
  const client = useQueryClient();
  const [state, send, actor] = useMachine(videoExport);
  const reports = useQuery({
    queryKey: ["reports", id],
    enabled: Boolean(id),
    queryFn: async () =>
      z.array(reportSchema).parse(await window.desktop.invoke("reports", { id: sessionId(id) })),
  });
  const reveal = useMutation({
    mutationKey: ["showExport", id],
    mutationFn: (version: string) => window.desktop.invoke("show", { id: sessionId(id), version }),
    onError: (error) => fail(error.message),
  });
  const resolution = useDeviceSettings((settings) => settings.exportResolution);
  const saveResolution = useMutation({
    mutationFn: async (value: ExportResolution) =>
      z
        .literal(value)
        .parse(await window.desktop.invoke("setExportResolution", { resolution: value })),
    onSuccess: (value) => updateSettingsCache(client, { exportResolution: value }),
  });
  const preferredResolution = resolution.data ?? defaultExportResolution;
  const render = useMutation({
    mutationFn: async ({ options, remember, mcp }: Request) => {
      const report = reportSchema
        .extend({ filename: z.string().optional() })
        .nullable()
        .parse(
          await window.desktop.invoke("export", {
            id: sessionId(id),
            project,
            options,
            ...(mcp ? { mcp } : null),
          }),
        );
      if (!report) {
        return null;
      }
      let remembered = false;
      if (remember && options.resolution) {
        send({ type: "REMEMBER" });
        try {
          await saveResolution.mutateAsync(options.resolution);
          remembered = true;
        } catch {
          fail("Video exported, but the default resolution couldn’t be saved.");
        }
      }
      return { ...report, remembered };
    },
    onSettled: (report) => {
      // Cancellation creates no version. A failed copy can still leave a
      // completed render in the project's history.
      if (report === null) {
        send({ type: "CANCEL" });
        return;
      }
      send({ type: report ? "DONE" : "FAIL" });
      void reports.refetch();
      resetHistory(0);
      if (report?.captionError) {
        fail("MP4 saved without additional files. " + report.captionError);
      }
    },
    onError: (e) => fail(e.message),
  });

  async function startExport(request: Request) {
    if (!actor.getSnapshot().can({ type: "START" })) {
      throw Error("An export is already in progress.");
    }
    send({ type: "START" });
    return render.mutateAsync(request);
  }
  return {
    reports,
    revealExport: reveal.mutate,
    resolution,
    saveResolution,
    preferredResolution,
    startExport,
    exporting: state.hasTag("busy"),
    exported: state.matches({ available: "exported" }),
    configuring: state.matches("configuring"),
    sendExport: send,
  };
}
