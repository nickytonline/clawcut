import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMachine, useSelector } from "@xstate/react";
import type { AgentReview } from "./agent-review";
import { sessionId } from "./desktop-ipc";
import { recoveredRequest } from "./recovered-request";

type Options = {
  id?: string;
  review: AgentReview;
  local?: string;
  observed?: string;
  setError: (error: string) => void;
};

export function useRequestCancellation({ id, review, local, observed, setError }: Options) {
  const client = useQueryClient();
  const [recovered, send, actor] = useMachine(
    recoveredRequest.provide({
      actions: {
        refreshHistory: () => {
          void client.invalidateQueries({ queryKey: ["conversation", id] });
        },
      },
    }),
  );
  // A local mutation refreshes its own conversation on success.
  const detached = local ? undefined : observed;
  useEffect(() => {
    send({ type: "OBSERVE", request: detached });
  }, [detached, send]);

  const localStopping = useSelector(review, (state) => state.matches({ asking: "stopping" }));
  const requestId = local ?? observed;
  const stopping = local
    ? localStopping
    : recovered.matches({ active: "stopping" }) && recovered.context.request === observed;
  const stop = useMutation({
    networkMode: "always",
    mutationFn: (request: string) =>
      window.desktop.invoke("cancelAsk", { id: sessionId(id), request }),
    onSuccess: () => client.invalidateQueries({ queryKey: ["agentStatus", id] }),
    onError: (error, request) => {
      if (review.getSnapshot().context.request === request) {
        review.send({ type: "CANCEL_FAILED" });
      } else if (actor.getSnapshot().context.request === request) {
        send({ type: "CANCEL_FAILED", request });
      } else {
        return;
      }
      setError(error.message);
    },
  });

  function stopRequest() {
    if (!requestId) {
      return;
    }
    if (local) {
      const state = review.getSnapshot();
      if (state.context.request !== local || !state.can({ type: "CANCEL" })) {
        return;
      }
      review.send({ type: "CANCEL" });
    } else {
      const cancel = { type: "CANCEL", request: requestId } as const;
      if (!actor.getSnapshot().can(cancel)) {
        return;
      }
      send(cancel);
    }
    setError("");
    stop.mutate(requestId);
  }
  return { requestId, stopping, stopRequest };
}
