import { assign, createMachine } from "xstate";

// The guest writes its PID to stderr. OpenShell logs the end of that same
// process after any decision that blocked it, so its line in the log means a
// denial would have been read already. Never infer that from elapsed time.
export const reportPid = "console.error(process.pid);";

export function guestPid(stderr) {
  return /^([1-9]\d*)(?:\r?\n|$)/.exec(stderr)?.[1];
}

export function endedProcess(line, started) {
  const match =
    /^\[(\d{10}\.\d+)\] \[sandbox\] \[OCSF\s*\] \[ocsf\] PROC:TERMINATE \[[A-Z]+\] [^\s()]+\((\d+)\) \[exit:/.exec(
      line,
    );
  // A buffered entry can refer to a previous process with a reused PID.
  if (match && Number(match[1]) * 1000 >= started) {
    return match[2];
  }
}

export const denialWait = createMachine(
  {
    context: ({ input }) => ({
      timeout: input.timeout,
      ended: [],
      pid: undefined,
      reason: undefined,
    }),
    initial: "waiting",
    states: {
      waiting: {
        // Without an end line, for example after a PID is missing or the log
        // falls behind, keep waiting for a denial until the request deadline.
        after: { deadline: "unverified" },
        on: {
          DENIED: {
            target: "denied",
            actions: assign({ reason: ({ event }) => event.reason }),
          },
          STOP: "unverified",
        },
        initial: "running",
        states: {
          // The log can report the end before the CLI itself has returned.
          running: {
            on: {
              LOGGED_END: {
                // Keep at most one live log window. Eviction falls back to the deadline.
                actions: assign({
                  ended: ({ context, event }) => [event.pid, ...context.ended].slice(0, 200),
                }),
              },
              EXITED: [
                {
                  guard: ({ context, event }) => context.ended.includes(event.pid),
                  target: "#unverified",
                },
                { target: "draining", actions: assign({ pid: ({ event }) => event.pid }) },
              ],
            },
          },
          draining: {
            on: {
              LOGGED_END: {
                guard: ({ context, event }) => context.pid === event.pid,
                target: "#unverified",
              },
            },
          },
        },
      },
      denied: { tags: "settled" },
      unverified: { id: "unverified", tags: "settled" },
    },
  },
  { delays: { deadline: ({ context }) => context.timeout } },
);
