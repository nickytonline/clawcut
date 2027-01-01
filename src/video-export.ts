import { useDeviceSettings, updateSettingsCache } from "./settings-query";
import { sessionId } from "./desktop-ipc";
import { useMachine } from "@xstate/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { assertEvent, assign, fromPromise, setup, waitFor } from "xstate";
import type { ActorRefFrom } from "xstate";
import type { DesktopCommands } from "./desktop-ipc";
import { z } from "zod";
import { defaultExportFps, defaultExportResolution, reportSchema } from "./model";
import type { ExportOptions, ExportResolution, Project } from "./model";

type ExportCommand = DesktopCommands["export"];
type Request = Pick<ExportCommand["input"], "options" | "mcp"> & { remember: boolean };
type Job = {
  render: () => Promise<ExportCommand["result"]>;
  preference?: ExportResolution;
  save: (resolution: ExportResolution) => Promise<ExportResolution>;
  refresh: () => void;
  fail: (message: string) => void;
};
export type VideoFormat = Required<Pick<ExportOptions, "resolution" | "fps">>;
type Context = {
  selection?: Partial<VideoFormat>;
  job?: Job;
  report?: NonNullable<ExportCommand["result"]> & { remembered: boolean };
  error?: Error;
};
type ExportEvent =
  | { type: "CONFIGURE" | "CLOSE" | "RESET" }
  | { type: "SELECT_FORMAT"; change: Partial<VideoFormat> }
  | { type: "START"; job: Job };

function activeJob({ context }: { context: Context }) {
  if (!context.job) {
    throw Error("Missing export.");
  }
  return context.job;
}

// The dialog and MCP share a single export slot. Keep it until the response
// can say whether the requested default actually changed.
export const videoExport = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: Context; events: ExportEvent },
  actors: {
    render: fromPromise(({ input }: { input: Job }) => input.render()),
    remember: fromPromise(({ input }: { input: Job }) => {
      if (!input.preference) {
        throw Error("Missing export resolution.");
      }
      return input.save(input.preference);
    }),
  },
  actions: {
    clear: assign({ job: undefined, report: undefined, error: undefined }),
    exported: ({ context: { job, report } }) => {
      job?.refresh();
      const warnings = [];
      if (report?.captionError) {
        warnings.push("MP4 saved without additional files. " + report.captionError);
      }
      if (job?.preference && !report?.remembered) {
        warnings.push("Video exported, but the default resolution couldn’t be saved.");
      }
      if (warnings.length) {
        job?.fail(warnings.join(" "));
      }
    },
  },
}).createMachine({
  context: {},
  initial: "available",
  on: { RESET: ".available.idle" },
  states: {
    available: {
      initial: "idle",
      states: {
        idle: { entry: "clear" },
        exported: {
          entry: ["exported", assign({ job: undefined })],
          after: { 3000: "idle" },
        },
        failed: { entry: assign({ job: undefined }) },
      },
      on: { CONFIGURE: "configuring", START: "rendering" },
    },
    configuring: {
      entry: "clear",
      exit: assign({ selection: undefined }),
      on: {
        SELECT_FORMAT: {
          actions: assign({
            selection: ({ context, event }) => ({ ...context.selection, ...event.change }),
          }),
        },
        START: "rendering",
        CLOSE: "available",
      },
    },
    rendering: {
      tags: "busy",
      entry: assign(({ event }) => {
        assertEvent(event, "START");
        return { job: event.job, report: undefined, error: undefined };
      }),
      invoke: {
        src: "render",
        input: activeJob,
        onDone: [
          { guard: ({ event }) => event.output === null, target: "available.idle" },
          {
            target: "rendered",
            actions: assign({
              report: ({ event }) =>
                event.output ? { ...event.output, remembered: false } : undefined,
            }),
          },
        ],
        onError: {
          target: "available.failed",
          actions: [
            assign({
              error: ({ event }) =>
                event.error instanceof Error ? event.error : Error(String(event.error)),
            }),
            ({ context }) => {
              // A failed destination copy can still leave a version in history.
              context.job?.refresh();
              context.job?.fail(context.error?.message ?? "Export failed.");
            },
          ],
        },
      },
    },
    rendered: {
      always: [
        { guard: ({ context }) => !!context.job?.preference, target: "remembering" },
        { target: "available.exported" },
      ],
    },
    remembering: {
      tags: "busy",
      invoke: {
        src: "remember",
        input: activeJob,
        onDone: {
          target: "available.exported",
          actions: assign({
            report: ({ context }) => context.report && { ...context.report, remembered: true },
          }),
        },
        onError: "available.exported",
      },
    },
  },
});

export async function runVideoExport(actor: ActorRefFrom<typeof videoExport>, job: Job) {
  const event = { type: "START", job } as const;
  if (!actor.getSnapshot().can(event)) {
    throw Error("An export is already in progress.");
  }
  actor.send(event);
  const { context } = await waitFor(actor, (state) => state.matches("available"));
  if (context.error) {
    throw context.error;
  }
  return context.report ?? null;
}

export function useVideoExport(
  id: string | undefined,
  project: Project,
  fail: (message: string) => void,
  resetHistory: (index: number) => void,
) {
  const client = useQueryClient();
  const [state, send, actor] = useMachine(videoExport);
  // Release callers on session changes and before React disconnects the actor.
  useLayoutEffect(() => () => send({ type: "RESET" }), [id, send]);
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
    // Global settings can be edited while a render is running.
    scope: { id: "exportResolution" },
    mutationFn: async (value: ExportResolution) =>
      z
        .literal(value)
        .parse(await window.desktop.invoke("setExportResolution", { resolution: value })),
    onSuccess: (value) => updateSettingsCache(client, { exportResolution: value }),
  });
  const preferredResolution = resolution.data ?? defaultExportResolution;
  const render = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async (input: ExportCommand["input"]) =>
      reportSchema
        .extend({ filename: z.string().optional() })
        .nullable()
        .parse(await window.desktop.invoke("export", input)),
  });

  function startExport({ options, remember, mcp }: Request) {
    return runVideoExport(actor, {
      render: () =>
        render.mutateAsync({ id: sessionId(id), project, options, ...(mcp ? { mcp } : null) }),
      preference: remember ? options.resolution : undefined,
      save: saveResolution.mutateAsync,
      refresh: () => {
        void reports.refetch();
        resetHistory(0);
      },
      fail,
    });
  }
  return {
    actor,
    reports,
    revealExport: reveal.mutate,
    resolution,
    saveResolution,
    preferredResolution,
    format: {
      resolution: state.context.selection?.resolution ?? preferredResolution,
      fps: state.context.selection?.fps ?? defaultExportFps,
    },
    selectFormat: (change: Partial<VideoFormat>) => send({ type: "SELECT_FORMAT", change }),
    startExport,
    exporting: state.hasTag("busy"),
    exported: state.matches({ available: "exported" }),
    configuring: state.matches("configuring"),
    sendExport: send,
  };
}
