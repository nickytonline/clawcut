import { assign, fromPromise, setup } from "xstate";
import { planAudio } from "./audio";
import type { Extraction, Project } from "./model";

export type AudioOperation = {
  project: Project;
  clipIds: Array<string>;
  isCurrent: () => boolean;
  probe: () => Promise<number>;
  extract: (input: Extraction) => Promise<Project>;
  edit: (next: Project) => boolean;
  notify: (message: string) => void;
  fail: (error: unknown) => void;
};

type Context = AudioOperation & { count: number; stream?: number; notice: string };
type Event = { type: "CHOOSE"; stream: number } | { type: "CANCEL" };

// One project revision owns the probe, optional choice and resulting edit.
export const audioOperation = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { input: AudioOperation; context: Context; events: Event },
  actors: {
    check: fromPromise(async ({ input }: { input: Context }) => {
      const { project, clipIds, stream } = input;
      const plan = planAudio(project, { clipIds, stream });
      // A different stream can change eligibility. Only the initial check needs a probe.
      const count = plan.eligible.length && stream === undefined ? await input.probe() : 0;
      const notice = plan.silent.length || plan.duplicates.length ? plan.message : "";
      return { eligible: plan.eligible.length, count, notice };
    }),
    extract: fromPromise(({ input }: { input: Context }) =>
      input.extract({ clipIds: input.clipIds, stream: input.stream }),
    ),
  },
  guards: {
    stale: ({ context }) => !context.isCurrent(),
  },
  actions: {
    changed: ({ context }) => context.fail(Error("Project changed. Select the clips again.")),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, count: 0, notice: "" }),
  initial: "checking",
  states: {
    checking: {
      invoke: {
        src: "check",
        input: ({ context }) => context,
        onDone: [
          { guard: "stale", target: "done", actions: "changed" },
          {
            guard: ({ event }) => !event.output.eligible,
            target: "done",
            actions: ({ context, event }) => context.notify(event.output.notice),
          },
          {
            guard: ({ event }) => event.output.count > 1,
            target: "choosing",
            actions: assign({ count: ({ event }) => event.output.count }),
          },
          {
            target: "extracting",
            actions: assign({ notice: ({ event }) => event.output.notice }),
          },
        ],
        onError: { target: "done", actions: ({ context, event }) => context.fail(event.error) },
      },
    },
    choosing: {
      on: {
        CANCEL: "done",
        CHOOSE: [
          { guard: "stale", target: "done", actions: "changed" },
          {
            guard: ({ context, event }) =>
              Number.isInteger(event.stream) && event.stream >= 0 && event.stream < context.count,
            target: "checking",
            actions: assign({ stream: ({ event }) => event.stream }),
          },
        ],
      },
    },
    extracting: {
      invoke: {
        src: "extract",
        input: ({ context }) => context,
        onDone: [
          { guard: "stale", target: "done", actions: "changed" },
          {
            target: "done",
            actions: ({ context, event: { output } }) => {
              if (context.edit(output) && context.notice) {
                context.notify(context.notice);
              }
            },
          },
        ],
        onError: { target: "done", actions: ({ context, event }) => context.fail(event.error) },
      },
    },
    done: { type: "final" },
  },
});
