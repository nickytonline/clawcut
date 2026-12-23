import { setup } from "xstate";

type NoticeEvent = { type: "MODIFIED" | "TOGGLE" | "CLOSE" };

// Commit the checkbox choice only when the dialog closes.
export const noteNotice = setup<Record<string, never>, NoticeEvent>({}).createMachine({
  context: {},
  initial: "hidden",
  states: {
    hidden: { on: { MODIFIED: "visible" } },
    visible: { tags: "open", on: { TOGGLE: "checked", CLOSE: "hidden" } },
    checked: { tags: "open", on: { TOGGLE: "visible", CLOSE: "dismissed" } },
    dismissed: { type: "final" },
  },
});
