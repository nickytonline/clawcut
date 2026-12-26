import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { z } from "zod";
import { packet } from "./mcp-review";

type Command = Exclude<z.infer<typeof packet>["call"], { name: "get_editor_state" }>;
type Bridge = {
  session: string;
  revision: string;
  busy: boolean;
  read: () => object;
  dispatch: (call: Command, request: string, respond: (value: object) => void) => void;
};

export function useEditorMcpBridge({ session, revision, busy, read, dispatch }: Bridge) {
  const desktop = window.desktop;
  const current = useRef<{ session: string; revision: string } | undefined>(undefined);
  useLayoutEffect(() => {
    current.current = busy ? undefined : { session, revision };
    return () => {
      current.current = undefined;
    };
  }, [session, revision, busy]);

  // Keep one IPC listener while reads and writes use the latest committed render.
  const receive = useEffectEvent((message: unknown) => {
    const parsed = packet.safeParse(message);
    if (!parsed.success || parsed.data.session !== session) {
      return;
    }
    const { request, revision: expected, call } = parsed.data;
    const respond = (value: object) =>
      void desktop.invoke("editorResult", { id: session, request, value }).catch(() => {});
    if (call.name === "get_editor_state") {
      respond({ ...read(), revision });
    } else if (expected !== revision) {
      respond({ error: "stale" });
    } else if (busy && call.name !== "control_cut_review") {
      respond({ error: "busy" });
    } else {
      dispatch(call, request, respond);
    }
  });
  useLayoutEffect(() => desktop?.onEditorCall?.(receive), [desktop]);

  // An async edit can complete after a project switch, a new revision or unmount.
  function isCurrent(expected: string) {
    return current.current?.session === session && current.current.revision === expected;
  }

  // The review actor serializes commands. Queue each acknowledgement alongside
  // the editor update so the next call sees committed selection and revision,
  // including commands like select that do not change the project.
  const [acknowledge, setAcknowledge] = useState<() => void>();
  useLayoutEffect(() => {
    acknowledge?.();
  }, [acknowledge]);

  function afterCommit() {
    return new Promise<void>((resolve) => {
      setAcknowledge(() => resolve);
    });
  }
  return { isCurrent, afterCommit };
}
