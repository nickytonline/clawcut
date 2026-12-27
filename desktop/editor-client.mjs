import { assign, createActor, createMachine, raise } from "xstate";
import { randomUUID } from "node:crypto";

const formLifetime = 300_000;

function formSlot(slot) {
  return {
    initial: "idle",
    on: {
      WAIT: {
        guard: ({ event }) => event.slot === slot,
        target: ".waiting",
        actions: assign({ [slot]: ({ event }) => event.form }),
      },
    },
    states: {
      idle: { entry: assign({ [slot]: undefined }) },
      waiting: {
        after: { [formLifetime]: "idle" },
        on: {
          ANSWER: {
            // Check the clock too, in case the Mac woke before the expiry timer ran.
            guard: ({ context: { [slot]: form }, event }) =>
              event.slot === slot &&
              event.id === form.id &&
              event.revision === form.revision &&
              event.args === form.args &&
              (event.cancel || event.target === form.target) &&
              Date.now() < form.expires,
            target: "idle",
            actions: "accept",
          },
        },
      },
    },
  };
}

// A client can read again while filling out a form. Each read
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
                actions: [
                  "accept",
                  raise(({ event }) => ({ type: "WAIT", slot: "destination", form: event.form })),
                ],
              },
            },
          },
        },
      },
      destination: formSlot("destination"),
      limits: formSlot("limits"),
      format: formSlot("format"),
      cuts: formSlot("cuts"),
    },
  },
  {
    guards: {
      current: ({ context, event }) => !!context.revision && event.revision === context.revision,
    },
    actions: { accept: ({ event }) => event.accept() },
  },
);

function form(revision, call, target) {
  return {
    id: randomUUID(),
    revision,
    args: JSON.stringify(call),
    target: JSON.stringify(target),
    expires: Date.now() + formLifetime,
  };
}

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
      const pending = form(revision, call);
      return consume({ type: "PROMPT", revision, form: pending }) ? pending.id : undefined;
    },
    answer: (modern, id, revision, call) =>
      modern &&
      consume({ type: "ANSWER", slot: "destination", id, revision, args: JSON.stringify(call) }),
    promptLimits(revision, failureId, channel) {
      const pending = form(revision, { failureId, channel });
      actor.send({ type: "WAIT", slot: "limits", form: pending });
      return pending.id;
    },
    answerLimits(revision, failureId, channel, id) {
      return consume({
        type: "ANSWER",
        slot: "limits",
        id: channel === "chat" ? actor.getSnapshot().context.limits?.id : id,
        revision,
        args: JSON.stringify({ failureId, channel }),
      });
    },
    promptCuts(revision, call, batch) {
      const pending = { ...form(revision, call), batch };
      actor.send({ type: "WAIT", slot: "cuts", form: pending });
      return pending.id;
    },
    takeCuts(id, revision, call) {
      const batch = actor.getSnapshot().context.cuts?.batch;
      return consume({ type: "ANSWER", slot: "cuts", id, revision, args: JSON.stringify(call) })
        ? batch
        : undefined;
    },
    formatTimeLeft(id) {
      const pending = actor.getSnapshot().context.format;
      return pending?.id === id ? Math.max(0, pending.expires - Date.now()) : 0;
    },
    // Format questions are part of a read and cannot authorize a write.
    promptFormat(revision, { choices, target }) {
      const pending = form(revision, choices, target);
      actor.send({ type: "WAIT", slot: "format", form: pending });
      return pending.id;
    },
    answerFormat: (id, revision, { choices, target }, action) =>
      consume({
        type: "ANSWER",
        slot: "format",
        id,
        revision,
        args: JSON.stringify(choices),
        target: JSON.stringify(target),
        cancel: action === "decline" || action === "cancel",
      }),
    close: () => actor.stop(),
  };
}
