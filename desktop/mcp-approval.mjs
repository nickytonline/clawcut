import { assign, createActor, createMachine } from "xstate";

const reviewWindow = 120_000;
const owns = ({ context, event }) =>
  context.owner?.session === event.session && context.owner?.request === event.request;

const offer = {
  target: "available",
  actions: assign(({ event }) => ({
    owner: event.owner,
    value: event.value,
    expires: Date.now() + reviewWindow,
  })),
};

// Uploads reserve the slot during decoding. A destination is ready immediately.
// Both can be taken directly, or kept past the IPC reply for human review.
const approval = createMachine(
  {
    initial: "idle",
    context: {},
    on: {
      DISMISS: {
        guard: ({ context, event }) =>
          context.owner?.session === event.session &&
          (event.request === undefined || context.owner?.request === event.request),
        target: ".idle",
      },
    },
    states: {
      idle: {
        entry: assign({
          owner: undefined,
          value: undefined,
          expires: undefined,
          controller: undefined,
          timeout: undefined,
        }),
        on: {
          PREPARE: {
            target: "preparing",
            actions: assign(({ event }) => ({
              owner: event.owner,
              timeout: event.timeout,
              controller: new AbortController(),
            })),
          },
          OFFER: offer,
        },
      },
      preparing: {
        after: { decode: "idle" },
        exit: ({ context }) => context.controller.abort(),
        on: {
          PREPARED: { ...offer, guard: ({ context, event }) => context.owner === event.owner },
        },
      },
      available: {
        after: { expiry: "idle" },
        initial: "dispatching",
        states: {
          dispatching: {
            on: {
              REVIEW: { guard: owns, target: "reviewing" },
              SETTLED: { guard: owns, target: "#approval.idle" },
            },
          },
          reviewing: {},
        },
        on: {
          TAKE: {
            guard: (args) =>
              owns(args) &&
              args.context.owner.version === args.event.version &&
              args.context.expires > Date.now(),
            actions: ({ context, event }) => event.accept(context.value),
            target: "idle",
          },
        },
      },
    },
    id: "approval",
  },
  {
    delays: {
      decode: ({ context }) => context.timeout,
      expiry: ({ context }) => Math.max(0, context.expires - Date.now()),
    },
  },
);

export function approvalSlot(active, expiredMessage) {
  const actor = createActor(approval).start();
  function publish(type, owner, value) {
    const event = { type, owner, value };
    if (!actor.getSnapshot().can(event)) {
      return;
    }
    actor.send(event);
    return actor.getSnapshot().context.expires;
  }
  return {
    prepare(owner, timeout) {
      if (!actor.getSnapshot().matches("idle")) {
        return;
      }
      actor.send({ type: "PREPARE", owner, timeout });
      return actor.getSnapshot().context.controller.signal;
    },
    prepared: (owner, value) => publish("PREPARED", owner, value),
    offer: (owner, value) => publish("OFFER", owner, value),
    review: (session, request) => actor.send({ type: "REVIEW", session, request }),
    settled: (session, request) => actor.send({ type: "SETTLED", session, request }),
    clear: (session, request) => actor.send({ type: "DISMISS", session, request }),
    take: (session, request, version) => {
      let result;
      if (active() === session) {
        actor.send({
          type: "TAKE",
          session,
          request,
          version,
          accept: (value) => {
            result = value;
          },
        });
      }
      if (result === undefined) {
        throw Error(expiredMessage);
      }
      return result;
    },
  };
}
