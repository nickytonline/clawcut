import { useLayoutEffect, useMemo } from "react";
import type { ReactNode } from "react";
import type { ActorRefFrom, SnapshotFrom } from "xstate";
import { useMachine, useSelector } from "@xstate/react";
import { fps, time } from "./model";
import { Modal } from "./ui";
import { decisionFor } from "./cut-review";
import type { cutReview } from "./cut-review";
import {
  CutReviewLayout,
  CutQueue,
  Example,
  LeaveReview,
  NavigateCuts,
  PlaySequence,
} from "./ReviewCuts";
import { useDialogueWords } from "./TranscriptEditor";
import { containsGap, dialogueExample, dialogueReview } from "./transcript-edit";
import type { SpeechReview } from "./transcript-edit";
import type { Workspace } from "./useEditorWorkspace";

export function TranscriptReview({
  workspace,
  review,
  errorBox,
}: {
  workspace: Workspace;
  review: SpeechReview;
  errorBox: ReactNode;
}) {
  const { speech, preview, revision, edit, show, fail, files, video } = workspace;
  const [state, send] = useMachine(dialogueReview, {
    input: {
      project: workspace.p,
      review,
      read: workspace.speechCurrent,
      commit: (next, frame) => {
        if (!edit(next)) {
          return false;
        }
        preview.setAt(frame);
        return true;
      },
      cancel: () => {
        show("");
        fail("");
      },
    },
  });
  const { data, isError } = useDialogueWords(workspace, state.matches("loading"));
  useLayoutEffect(() => {
    send({
      type: "SYNC",
      busy: !!files.busy,
      exporting: video.exporting,
      reviewing: preview.reviewing,
      agentRequest: !!preview.agentRequest,
    });
  }, [
    send,
    revision,
    speech.status,
    files.busy,
    video.exporting,
    preview.reviewing,
    preview.agentRequest,
  ]);
  useLayoutEffect(() => {
    if (isError) {
      send({ type: "LOAD_FAILED" });
    } else if (data) {
      send({ type: "LOADED", words: data });
    }
  }, [data, isError, send]);
  return (
    <Modal guardEscape title="Review transcript cuts" close={() => send({ type: "REQUEST_CLOSE" })}>
      {errorBox}
      {state.matches("invalidated") && (
        <p role="alert">
          The timeline, transcript or access changed. Close and start a new review.
        </p>
      )}
      {state.matches("loading") && <p role="status">Checking words…</p>}
      {state.matches("failed") && (
        <p role="alert">Unable to load this transcript. Close and retry.</p>
      )}
      {state.matches("empty") && (
        <p role="status">
          No matching words in{" "}
          {review.within
            ? "the selected passage"
            : review.targets
              ? "the selected clips"
              : "this timeline"}
          . Only recognized words can be matched.
        </p>
      )}
      {state.matches("active") && state.children.cuts && (
        <Review workspace={workspace} source={state} actor={state.children.cuts} />
      )}
    </Modal>
  );
}

function Review({
  workspace,
  source,
  actor,
}: {
  workspace: Workspace;
  source: SnapshotFrom<typeof dialogueReview>;
  actor: ActorRefFrom<typeof cutReview>;
}) {
  const state = useSelector(actor, (s) => s);
  const send = actor.send;
  const { preview, id } = workspace;
  const { words, passages, review } = source.context;
  const { boundaries, index, choices, mode, auto, draft, failure } = state.context;
  const current = boundaries[index];
  const example = useMemo(
    () => dialogueExample(state.context, preview.plan),
    [state.context, preview.plan],
  );
  if (state.matches("invalidated")) {
    return (
      <p role="alert">The timeline, transcript or access changed. Close and start a new review.</p>
    );
  }
  const caption = (first: number, last: number) =>
    words
      .slice(first, last + 1)
      .map((w) => w.text)
      .join(" ");
  const selected = passages[index];
  const kept = decisionFor(choices[index]) === "Keep";
  return (
    <CutReviewLayout
      state={state}
      send={send}
      queue={
        <CutQueue
          rows={boundaries.map((range, i) => ({
            ...range,
            included: decisionFor(choices[i]) !== "Keep",
            description: caption(passages[i].first, passages[i].last),
          }))}
          context={state.context}
          send={send}
          frames={preview.plan.duration}
          removed={draft?.removed ?? 0}
          apply={state.can({ type: "APPLY" }) ? () => send({ type: "APPLY" }) : undefined}
          cancel={() => send({ type: "REQUEST_CLOSE" })}
        >
          <p>
            Cuts close time on <strong>all tracks</strong>, including music.
          </p>
          {!review.selection && !review.request.search && !review.request.fillers && (
            <p>“Ah” can be a reaction. Those matches start unchecked.</p>
          )}
          {(failure || draft?.error) && <p role="alert">{failure ?? draft?.error}</p>}
        </CutQueue>
      }
      confirmation={
        state.matches("confirmingExit") && (
          <LeaveReview
            cached={false}
            send={send}
            changed={choices.some(
              (choice, i) =>
                choice?.included !== passages[i].included ||
                boundaries[i].start !== passages[i].start ||
                boundaries[i].end !== passages[i].end,
            )}
          />
        )
      }
    >
      <div className="row">
        <span className="text-(--dim)">
          {review.origin === "mcp" ? "MCP · " : review.origin === "agent" ? "Agent · " : ""}
          Transcript ·{" "}
          {review.within
            ? "Selected passage"
            : review.selection
              ? "Selected words"
              : review.targets
                ? "Selected clips"
                : "Whole timeline"}
        </span>
        <PlaySequence auto={auto} send={send} />
      </div>
      <div className="row">
        <strong className="text-[15px]" aria-live="polite">
          Cut {index + 1} of {passages.length}
        </strong>
        <span className="font-mono text-(--dim)">
          {time(current.start)} – {time(current.end)} ·{" "}
          {((current.end - current.start) / fps).toFixed(2)}s
        </span>
      </div>
      {id && (
        <Example
          session={id}
          p={mode === "Proposed" && draft?.next ? draft.next : workspace.p}
          {...{ example, state, send, mode, kept }}
          keptLabel="Selection only"
          muted={preview.muted}
          mute={preview.mute}
        />
      )}
      <p className="wrap-anywhere">
        {caption(Math.max(0, selected.first - 3), selected.first - 1)}{" "}
        <strong className="underline">{caption(selected.first, selected.last)}</strong>{" "}
        {caption(selected.last + 1, selected.last + 3)}
      </p>
      <NavigateCuts index={index} next={index + 1 < passages.length} send={send}>
        <div className="cut-options" role="group" aria-label="Decision for this cut">
          {(["Keep", "Cut"] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={(decisionFor(choices[index]) ?? "Cut") === choice}
              onClick={() => send({ type: "DECIDE", choice })}
            >
              {choice === "Keep" ? "Keep footage" : "Cut words"}
            </button>
          ))}
        </div>
      </NavigateCuts>
      <div className="row flex-wrap justify-between">
        {(["start", "end"] as const).map((edge) => (
          <div key={edge} className="row">
            <span>{edge === "start" ? "Start" : "End"}</span>
            <kbd>{time(current[edge])}</kbd>
            {([-1, 1] as const).map((delta) => {
              const event = { type: "ADJUST", edge, delta } as const;
              const label = `Move ${edge} one frame ${delta < 0 ? "earlier" : "later"}`;
              return (
                <button
                  key={delta}
                  type="button"
                  className="soft"
                  aria-label={label}
                  title={label}
                  disabled={!state.can(event)}
                  onClick={() => send(event)}
                >
                  {delta < 0 ? "−" : "+"}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {containsGap(words, selected) && (
        <p role="status">
          This passage includes a gap of at least a second. Check the screen action before cutting.
        </p>
      )}
      <p className="text-xs text-(--dim)">← → Navigate · K Keep · C Cut · O Compare</p>
    </CutReviewLayout>
  );
}
