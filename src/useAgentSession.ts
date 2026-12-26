import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { sessionId } from "./desktop-ipc";
import type { DesktopCommands } from "./desktop-ipc";
import type { AgentReview } from "./agent-review";
import { sequenceIntent } from "./composition";
import {
  apply,
  conversation,
  editorReply,
  validAction,
  mediaJob,
  projectSchema,
  visualRecipe,
} from "./model";
import type { EditorReply, Project } from "./model";
import { useRequestCancellation } from "./useRequestCancellation";

type Question = {
  input: DesktopCommands["ask"]["input"];
  historyRevision?: Parameters<typeof apply>[2];
};

// A question that ended without an answer. Saved history and model context hold
// only completed exchanges, so these stay in this window.
export type Unanswered = {
  request: string;
  chatId: string;
  question: string;
  endedAt: string;
  outcome: "Stopped" | "Failed";
};

const answer = editorReply.or(z.strictObject({ cancelled: z.literal(true) }));
async function ask({ input, historyRevision }: Question) {
  // History is local edit context. Only send the explicitly prepared IPC payload.
  const response = answer.parse(await window.desktop.invoke("ask", input));
  if ("cancelled" in response) {
    return null;
  }
  const { edits, extraction, image, globalAsset, animation, composition, command, web } = response;
  const proposal =
    edits.length || extraction || image || globalAsset || animation || composition || command
      ? {
          revision: input.revision,
          extraction,
          command,
          image,
          globalAsset,
          animation,
          composition,
          request: input.request,
          p: input.project,
          edits,
          next: apply(input.project, edits, historyRevision),
        }
      : undefined;
  return { proposal, sources: web, speechFrame: response.speechFrame };
}

type Options = {
  seekSpeech: (frame: number) => void;
  id?: string;
  review: AgentReview;
  edit: (project: Project, request: string) => boolean;
  isCurrent: (revision: string) => boolean;
  pausePlayback: () => void;
  restoreDraft: (question: string, focus: boolean) => void;
  onReply: (sources: EditorReply["web"]) => void;
  setError: (message: string) => void;
};

export function useAgentSession({
  seekSpeech,
  id,
  review,
  edit,
  isCurrent,
  pausePlayback,
  restoreDraft,
  onReply,
  setError,
}: Options) {
  const agent = useQuery({
    queryKey: ["agentStatus", id],
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (query) =>
      query.state.data === "ready" || query.state.data === "unavailable" ? 2000 : 400,
    queryFn: async () =>
      z
        .union([
          z.enum(["starting", "ready", "thinking", "unavailable", "restarting"]),
          z.object({ request: mediaJob.shape.request, label: z.string().max(180) }),
        ])
        .parse(await window.desktop.invoke("agentStatus", { id: sessionId(id) })),
  });
  const activeRequest = typeof agent.data === "object" ? agent.data : undefined;
  const status =
    typeof agent.data === "string"
      ? agent.data
      : activeRequest
        ? "thinking"
        : agent.isError
          ? "unavailable"
          : "starting";
  const prior = useQuery({
    queryKey: ["conversation", id],
    enabled: Boolean(id),
    queryFn: async () =>
      conversation.parse(await window.desktop.invoke("conversation", { id: sessionId(id) })),
  });
  async function installSequence(base: Project, request: string, replace: boolean) {
    return projectSchema.parse(
      await window.desktop.invoke("addAnimation", {
        id: sessionId(id),
        project: base,
        request,
        replace,
      }),
    );
  }

  const [unanswered, setUnanswered] = useState<Array<Unanswered>>([]);
  function keepQuestion(input: Question["input"], outcome: Unanswered["outcome"]) {
    const { request, chatId, question } = input;
    const endedAt = new Date().toISOString();
    setUnanswered((items) => [...items, { request, chatId, question, endedAt, outcome }]);
  }

  const task = useMutation({
    gcTime: 0,
    mutationFn: ask,
    onSuccess: async (result, { input }) => {
      if (review.getSnapshot().context.request !== input.request) {
        return;
      }
      if (!result) {
        review.send({ type: "FINISH", request: input.request });
        keepQuestion(input, "Stopped");
        restoreDraft(input.question, true);
        return;
      }
      await prior.refetch();
      if (review.getSnapshot().context.request !== input.request) {
        return;
      }
      const { proposal, sources, speechFrame } = result;
      onReply(sources);
      if (
        speechFrame !== undefined &&
        !proposal &&
        review.getSnapshot().matches({ asking: "running" })
      ) {
        if (
          isCurrent(input.revision) &&
          validAction(input.project, { action: "seek", frame: speechFrame })
        ) {
          seekSpeech(speechFrame);
        } else {
          setError("The timeline changed. Search again.");
        }
      }
      const placement =
        proposal?.composition && !proposal.composition.reviewOnly && sequenceIntent(input.question);
      if (placement === "append" || placement === "replace") {
        const current = () =>
          review.getSnapshot().context.request === input.request && isCurrent(input.revision);
        if (!current()) {
          throw Error("The project changed during rendering. Ask again to refresh.");
        }
        const next = await installSequence(input.project, input.request, placement === "replace");
        if (!current() || !edit(next, input.request)) {
          throw Error("The sequence was not applied. Check the current project and try again.");
        }
        review.send({ type: "FINISH", request: input.request });
        return;
      }
      review.send({ type: "FINISH", request: input.request, proposal });
      if (review.getSnapshot().context.proposal !== proposal) {
        return;
      }
      const picture = proposal && visualRecipe(proposal.edits);
      if (
        proposal &&
        (proposal.composition ||
          proposal.animation?.replaceClip ||
          (picture && proposal.p.clips.some((c) => c.id === picture.id && !c.card && c.asset)))
      ) {
        pausePlayback();
        review.send({ type: "COMPARE" });
      }
    },
    onError: (e, { input }) => {
      if (review.getSnapshot().context.request !== input.request) {
        return;
      }
      review.send({ type: "FINISH", request: input.request });
      setError(e.message.replace(/^Error invoking remote method 'editor': (?:Error: )?/, ""));
      keepQuestion(input, "Failed");
      restoreDraft(input.question, false);
    },
    onSettled: async () => {
      await agent.refetch();
    },
  });
  const inProgress = task.isPending || status === "thinking";
  const { requestId, stopping, stopRequest } = useRequestCancellation({
    id,
    review,
    local: task.isPending ? task.variables.input.request : undefined,
    observed: activeRequest?.request,
    setError,
  });

  return {
    status,
    activeRequest,
    prior,
    unanswered,
    loading: agent.isPending || prior.isPending,
    ask: task.mutate,
    sentQuestion: task.variables?.input,
    sending: task.isPending,
    inProgress,
    requestId,
    stopping,
    stopRequest,
    installSequence,
  };
}
