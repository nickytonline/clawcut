import { setup } from "xstate";

type SourceEvent = { type: "SOURCE_ERROR" | "PROXY_READY" | "PROXY_ERROR" | "IMAGE_ERROR" };

// A held picture can have two decoders for the same source. Both may report
// the original failure before React commits the switch to a proxy.
export const previewSource = setup<Record<string, never>, SourceEvent>({}).createMachine({
  context: {},
  initial: "original",
  states: {
    original: { on: { SOURCE_ERROR: "preparing", IMAGE_ERROR: "failed" } },
    preparing: { on: { PROXY_READY: "proxy", PROXY_ERROR: "failed" } },
    proxy: { on: { PROXY_ERROR: "failed" } },
    failed: {},
  },
});
