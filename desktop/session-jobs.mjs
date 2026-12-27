import { and, assign, createActor, createMachine, not, stateIn } from "xstate";

// An agent turn may call the web broker, and an export may overlap a save.
// Model independent jobs in parallel while sharing the project switch guard.
function job(start, finish, { guard, tags } = {}) {
  return {
    initial: "idle",
    states: {
      idle: { on: { [start]: { target: "running", guard } } },
      running: { tags, on: { [finish]: "idle" } },
    },
  };
}

const switching = "blocksSwitch";
const restarting = stateIn({ gateway: "running" });
const asking = stateIn({ request: "asking" });
const lifecycle = createMachine(
  {
    type: "parallel",
    context: {},
    states: {
      manifest: job("SAVE", "SAVED", { tags: switching }),
      video: {
        initial: "idle",
        states: {
          idle: {
            entry: assign({ render: undefined }),
            on: { EXPORT: "choosing" },
          },
          // Native dialogs may still be open. There is nothing to cancel yet.
          choosing: {
            tags: switching,
            on: {
              EXPORT_RENDER: {
                target: "rendering",
                actions: assign({ render: ({ event }) => event.active }),
              },
              EXPORTED: "idle",
            },
          },
          rendering: {
            tags: switching,
            on: { EXPORT_DELIVER: "delivering", EXPORTED: "idle" },
          },
          // The video is finished. Quitting waits for the copies instead of
          // leaving a new video beside old captions.
          delivering: { tags: switching, on: { EXPORTED: "idle" } },
        },
      },
      comparison: job("COMPARE", "COMPARED"),
      skills: job("UPDATE_SKILLS", "SKILLS_DONE", { guard: not(asking) }),
      web: job("WEB", "WEB_DONE", { guard: not(restarting) }),
      gateway: job("RESTART", "RESTARTED", {
        guard: and([not(asking), stateIn({ web: "idle" })]),
        tags: switching,
      }),
      request: {
        initial: "idle",
        states: {
          idle: {
            entry: assign({ active: undefined }),
            on: {
              ASK: { target: "asking", guard: not(restarting), actions: "register" },
              PREVIEW: { target: "rendering", guard: not(restarting), actions: "register" },
              SAVE_LIMITS: "savingLimits",
            },
          },
          savingLimits: {
            tags: switching,
            on: { LIMITS_SETTLED: "idle" },
          },
          asking: {
            tags: switching,
            on: {
              LABEL: {
                actions: assign({
                  active: ({ context, event }) => ({ ...context.active, label: event.label }),
                }),
              },
              TRANSCRIPT_READ: {
                guard: "sameRequest",
                actions: assign({
                  active: ({ context, event }) => ({
                    ...context.active,
                    transcriptRecipient: event.recipient,
                    seekRevision: event.seekRevision,
                  }),
                }),
              },
              TIMELINE_SYNCED: {
                guard: ({ context, event }) =>
                  !!context.active.seekRevision && context.active.seekRevision !== event.revision,
                actions: "abort",
              },
              TRANSCRIPT_ACCESS_CHANGED: {
                guard: ({ context, event }) =>
                  !!context.active.transcriptRecipient &&
                  !event.access[context.active.transcriptRecipient],
                actions: "abort",
              },
              CANCEL_ASK: { guard: "sameRequest", actions: "abort" },
              ANSWERED: {
                target: "idle",
                actions: assign({ agentOffer: ({ event }) => event.offer }),
              },
            },
          },
          rendering: {
            tags: switching,
            on: {
              CANCEL_PREVIEW: { guard: "sameRequest", actions: "abort" },
              RENDERED: {
                target: "idle",
                actions: assign({ previewOffer: ({ event }) => event.offer }),
              },
            },
          },
        },
      },
    },
  },
  {
    guards: { sameRequest: ({ context, event }) => context.active.request === event.request },
    actions: {
      register: assign({ active: ({ event }) => event.active }),
      abort: ({ context }) => context.active.controller.abort(),
    },
  },
);

// Sessions also cross the worker boundary. Keep actors out of serialized data.
const actors = new WeakMap();
export function sessionJobs(session) {
  if (!actors.has(session)) {
    const actor = createActor(lifecycle).start();
    actors.set(session, {
      begin(type, active) {
        const event = { type, active };
        if (actor.getSnapshot().status !== "active" || !actor.getSnapshot().can(event)) {
          return false;
        }
        actor.send(event);
        return true;
      },
      send: (event) => actor.send(event),
      get previewOffer() {
        return actor.getSnapshot().context.previewOffer;
      },
      get agentOffer() {
        return actor.getSnapshot().context.agentOffer;
      },
      get blocksSwitch() {
        return actor.getSnapshot().hasTag(switching);
      },
      get saving() {
        return actor.getSnapshot().matches({ manifest: "running" });
      },
      get restarting() {
        return actor.getSnapshot().matches({ gateway: "running" });
      },
      get exporting() {
        return actor.getSnapshot().matches({ video: "rendering" });
      },
      get rendering() {
        return actor.getSnapshot().matches({ request: "rendering" });
      },
      get asking() {
        const snapshot = actor.getSnapshot();
        return snapshot.matches({ request: "asking" }) ? snapshot.context.active : undefined;
      },
      // Returns the export's remaining cleanup or copying so quitting can wait.
      close() {
        const { active, render } = actor.getSnapshot().context;
        active?.controller.abort();
        if (this.exporting) {
          render.controller.abort();
        }
        actor.stop();
        return render?.done;
      },
    });
  }
  return actors.get(session);
}
