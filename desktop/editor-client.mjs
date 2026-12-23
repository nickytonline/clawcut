import { assign, createActor, createMachine, raise } from "xstate";
import { randomUUID } from "node:crypto";

const formLifetime = 300_000;

// A client can read again while filling out a destination form. Each read
// authorizes one new command. A reply consumes only its own pending form.
const connection = createMachine(
  {
    type: "parallel",
    context: {},
    states: {
      revision: {
        initial: "unread",
        on: {
          READ: {
            target: ".ready",
            actions: assign({ revision: ({ event }) => event.revision }),
          },
        },
        states: {
          unread: { entry: assign({ revision: undefined }) },
          ready: {
            on: {
              COMMAND: { guard: "current", target: "unread", actions: "accept" },
              PROMPT: {
                guard: "current",
                target: "unread",
                actions: ["accept", raise(({ event }) => ({ type: "WAIT", form: event.form }))],
              },
            },
          },
        },
      },
      destination: {
        initial: "idle",
        on: {
          WAIT: {
            target: ".waiting",
            actions: assign({ form: ({ event }) => event.form }),
          },
        },
        states: {
          idle: { entry: assign({ form: undefined }) },
          waiting: {
            after: { [formLifetime]: "idle" },
            on: {
              ANSWER: {
                // Check the clock too, in case the Mac woke before the expiry timer ran.
                guard: ({ context: { form }, event }) =>
                  event.modern &&
                  event.id === form.id &&
                  event.revision === form.revision &&
                  event.args === form.args &&
                  Date.now() < form.expires,
                target: "idle",
                actions: "accept",
              },
            },
          },
        },
      },
    },
  },
  {
    guards: {
      current: ({ context, event }) => !!context.revision && event.revision === context.revision,
    },
    actions: { accept: ({ event }) => event.accept() },
  },
);

export function editorClient() {
  const actor = createActor(connection).start();
  function consume(event) {
    // Decide and consume in one transition, even at the expiry boundary.
    let accepted = false;
    actor.send({
      ...event,
      accept: () => {
        accepted = true;
      },
    });
    return accepted;
  }
  return {
    read: (revision) => actor.send({ type: "READ", revision }),
    command: (revision) => consume({ type: "COMMAND", revision }),
    prompt(revision, call) {
      const id = randomUUID();
      const accepted = consume({
        type: "PROMPT",
        revision,
        form: {
          id,
          revision,
          args: JSON.stringify(call),
          expires: Date.now() + formLifetime,
        },
      });
      return accepted ? id : undefined;
    },
    answer: (modern, id, revision, call) =>
      consume({ type: "ANSWER", modern, id, revision, args: JSON.stringify(call) }),
    close: () => actor.stop(),
  };
}
