import { setup } from "xstate";

type Event = {
  type: "REVIEW" | "EDIT" | "INSPECT" | "SHARING" | "CLOSE" | "MODEL_CHANGED" | "SENT";
};

// Reviewing the prompt, inspecting context and opening sharing options can
// overlap. A provider switch invalidates all three, even with the same draft.
export const sendReview = setup<Record<string, never>, Event>({}).createMachine({
  context: {},
  initial: "composer",
  on: {
    MODEL_CHANGED: { target: ".composer", reenter: true },
    SENT: { target: ".composer", reenter: true },
  },
  states: {
    composer: {
      type: "parallel",
      states: {
        approval: {
          initial: "draft",
          states: {
            draft: { on: { REVIEW: "confirming" } },
            confirming: { tags: "confirming", on: { EDIT: "draft" } },
          },
        },
        context: {
          initial: "hidden",
          states: {
            hidden: { on: { INSPECT: "visible" } },
            visible: { tags: "inspecting", on: { INSPECT: "hidden" } },
          },
        },
        options: {
          initial: "closed",
          states: {
            closed: { on: { SHARING: "open" } },
            open: { tags: "sharing", on: { CLOSE: "closed" } },
          },
        },
      },
    },
  },
});
