import { assign, fromPromise, setup } from "xstate";

// Only code reached from the frame entry point can be replaced in place.
// The main executable also serves as the worker for non-UI operations.
export function changeKind(file) {
  const name = file.replaceAll("\\", "/");
  if (name.split("/").some((part) => part.startsWith("."))) {
    return;
  }
  if (
    /^studio\/src\/(view|panels|workspace|menu|export_view|setup_view|skill_view|scrubber|tracks)\.blood$/.test(
      name,
    )
  ) {
    return "frame";
  }
  if (/^(studio|dev)\/.*\.(blood|c|m)$/.test(name)) {
    return "host";
  }
  if (
    name.endsWith(".blood") ||
    name === "package.lock" ||
    /^studio\/icons\.(json|png)$/.test(name)
  ) {
    return "resources";
  }
}

const rank = ["none", "frame", "host", "resources"];
const combine = (a, b) => rank[Math.max(rank.indexOf(a), rank.indexOf(b))];

// Keep one compiler alive at a time. A save during a build schedules another
// pass. A failed host build must still be retried if the next edit is visual.
export function watchMachine(build, report) {
  const queue = assign({ pending: ({ context, event }) => combine(context.pending, event.kind) });
  return setup({ actors: { build: fromPromise(build) } }).createMachine({
    initial: "waiting",
    context: { pending: "none", current: "none" },
    states: {
      waiting: { on: { CHANGE: { target: "settling", actions: queue } } },
      settling: {
        on: { CHANGE: { target: "settling", reenter: true, actions: queue } },
        after: { 150: "building" },
      },
      building: {
        entry: assign(({ context }) => ({ current: context.pending, pending: "none" })),
        on: { CHANGE: { actions: queue } },
        invoke: {
          src: "build",
          input: ({ context }) => context.current,
          onDone: [
            { guard: ({ context }) => context.pending !== "none", target: "settling" },
            { target: "waiting" },
          ],
          onError: {
            target: "failed",
            actions: ({ event }) => report(event.error),
          },
        },
      },
      failed: {
        always: [
          {
            guard: ({ context }) => context.pending !== "none",
            target: "settling",
            actions: assign({
              pending: ({ context }) => combine(context.pending, context.current),
            }),
          },
          { target: "waiting", actions: assign({ pending: ({ context }) => context.current }) },
        ],
      },
    },
  });
}
