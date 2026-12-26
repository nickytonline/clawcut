import { useEffect, useEffectEvent, useRef } from "react";
import type { UIEvent } from "react";
import { useMachine } from "@xstate/react";
import { setup } from "xstate";

const chatScroll = setup<Record<string, never>, { type: "READ_HISTORY" | "FOLLOW" }>(
  {},
).createMachine({
  context: {},
  initial: "following",
  states: {
    following: { on: { READ_HISTORY: "reading" } },
    reading: { on: { FOLLOW: "following" } },
  },
});

type ChatContent = {
  history: ReadonlyArray<unknown> | undefined;
  chat: string | undefined;
  inProgress: boolean;
  proposal: string | undefined;
  network?: string;
  error: string;
};

export function useChatScroll({
  history,
  chat,
  inProgress,
  proposal,
  network,
  error,
}: ChatContent) {
  const list = useRef<HTMLDivElement>(null);
  const [state, send] = useMachine(chatScroll);
  const readingHistory = state.matches("reading");
  function followLatest() {
    send({ type: "FOLLOW" });
  }
  function onScroll(event: UIEvent<HTMLDivElement>) {
    const view = event.currentTarget;
    if (view.clientHeight) {
      const distance = view.scrollHeight - view.scrollTop - view.clientHeight;
      send({ type: distance > 32 ? "READ_HISTORY" : "FOLLOW" });
    }
  }

  useEffect(() => {
    if (list.current && !readingHistory) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [history, chat, inProgress, proposal, network, error, readingHistory]);

  // Docking, resizing and a growing draft all change the available reading space.
  const resize = useEffectEvent((view: HTMLDivElement) => {
    if (!view.clientHeight) {
      return;
    }
    if (!readingHistory) {
      view.scrollTop = view.scrollHeight;
    } else if (view.scrollHeight <= view.clientHeight) {
      followLatest();
    }
  });
  useEffect(() => {
    const view = list.current;
    if (!view || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => resize(view));
    observer.observe(view);
    return () => observer.disconnect();
  }, []);
  return { list, readingHistory, onScroll, followLatest };
}
