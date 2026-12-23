import { assign, createMachine } from "xstate";

function deadline(name) {
  switch (name) {
    case "extract_audio":
    case "export_video":
      return 7_200_000;
    case "open_project":
    case "create_project":
    case "allow_domain":
      return 30_000;
    default:
      return 5000;
  }
}

// Keep the original deadline across a switch. Only the initiating request
// can be acknowledged by the newly installed renderer.
export const editorRequest = createMachine(
  {
    context: ({ input }) => input,
    initial: "waiting",
    after: { deadline: ".expired" },
    on: {
      CANCEL: ".expired",
      RETIRE: { guard: "ownsSession", target: ".retired" },
    },
    states: {
      waiting: {
        on: {
          REPLY: { guard: "ownsSession", target: "answered" },
          RETIRE: {
            guard: ({ context, event }) =>
              context.session === event.session &&
              event.next &&
              context.request === event.request &&
              (context.name === "open_project" || context.name === "create_project"),
            target: "switching",
            actions: assign({ session: ({ event }) => event.next }),
          },
        },
      },
      switching: {
        on: {
          REPLY: {
            guard: ({ context, event }) =>
              context.session === event.session && event.value?.status === "opened",
            target: "answered",
          },
        },
      },
      answered: { type: "final", output: ({ event }) => ({ value: event.value }) },
      retired: { type: "final", output: { error: "The open project changed." } },
      expired: { type: "final", output: { error: "The editor request expired." } },
    },
    output: ({ event }) => event.output,
  },
  {
    guards: { ownsSession: ({ context, event }) => context.session === event.session },
    delays: { deadline: ({ context }) => deadline(context.name) },
  },
);
