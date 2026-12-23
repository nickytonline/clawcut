import { assign, setup } from "xstate";

const scrubAudioKey = "clawcut.scrubAudio";
function initialScrubAudio() {
  try {
    return localStorage.getItem(scrubAudioKey) !== "false";
  } catch {
    return true;
  }
}

type PlaybackEvent =
  | { type: "PLAY" | "STOP" | "SCRUB" | "RELEASE" | "TOGGLE_AUDIO" }
  | { type: "SET_AUDIO"; enabled: boolean };

export const playback = setup<{ scrubAudio: boolean }, PlaybackEvent>({})
  .extend({
    actions: {
      persist: ({ context }) => {
        try {
          localStorage.setItem(scrubAudioKey, String(context.scrubAudio));
        } catch {
          // Keep the preference for this window if device storage is unavailable.
        }
      },
    },
  })
  .createMachine({
    type: "parallel",
    context: () => ({ scrubAudio: initialScrubAudio() }),
    states: {
      transport: {
        initial: "paused",
        states: {
          paused: { on: { PLAY: "playing", SCRUB: "scrubbingPaused" } },
          playing: { on: { STOP: "paused", SCRUB: "scrubbingPlaying" } },
          scrubbingPaused: { on: { RELEASE: "paused", STOP: "paused" } },
          scrubbingPlaying: { on: { RELEASE: "playing", STOP: "paused" } },
        },
      },
      feedback: {
        initial: "hidden",
        on: {
          TOGGLE_AUDIO: {
            target: ".visible",
            actions: [assign({ scrubAudio: ({ context }) => !context.scrubAudio }), "persist"],
          },
          SET_AUDIO: {
            target: ".hidden",
            actions: [assign({ scrubAudio: ({ event }) => event.enabled }), "persist"],
          },
        },
        states: {
          hidden: {},
          visible: { after: { 1600: "hidden" } },
        },
      },
    },
  });
