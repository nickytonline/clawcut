import { assign, setup } from "xstate";

// The project store owns undo history. Only the last restore in this open
// review gets an inline Undo, and only while it is still the latest edit.
export type Restoration = {
  revision: string;
  key: string;
  position: number;
  frames: number;
  at: number;
  longest: boolean;
};
type Event = { type: "RESTORED"; change: Restoration } | { type: "UNDO"; revision: string };

export const cutRestoration = setup({
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unnecessary-type-assertion
  types: {} as { context: { change?: Restoration }; events: Event },
  actions: { undo: () => {} },
}).createMachine({
  initial: "reviewing",
  context: {},
  on: {
    RESTORED: { target: ".restored", actions: assign({ change: ({ event }) => event.change }) },
  },
  states: {
    reviewing: {},
    restored: {
      on: {
        UNDO: {
          guard: ({ event, context }) => context.change?.revision === event.revision,
          target: "reviewing",
          actions: "undo",
        },
      },
    },
  },
});
