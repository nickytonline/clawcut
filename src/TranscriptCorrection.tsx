import { useLayoutEffect } from "react";
import { useMachine } from "@xstate/react";
import type { InputFrom } from "xstate";
import { textCorrection } from "./transcript-edit";
import { useDialogueWords } from "./TranscriptEditor";
import { Modal } from "./ui";
import type { Workspace } from "./useEditorWorkspace";

export function TranscriptCorrection({
  workspace,
  review,
  direct,
  complete,
}: {
  workspace: Workspace;
} & Pick<InputFrom<typeof textCorrection>, "review" | "direct" | "complete">) {
  const { speech, revision, files, video, preview } = workspace;
  const [state, send] = useMachine(textCorrection, {
    input: {
      project: workspace.p,
      review,
      direct,
      complete,
      read: workspace.speechCurrent,
      commit: workspace.edit,
    },
  });
  const words = useDialogueWords(workspace, state.matches("loading"));
  useLayoutEffect(() => {
    send({ type: "SYNC" });
  }, [
    send,
    revision,
    speech.status,
    files.busy,
    video.exporting,
    preview.agentRequest,
    preview.reviewing,
  ]);
  useLayoutEffect(() => {
    if (words.data) {
      send({ type: "LOADED", words: words.data });
    } else if (words.isError) {
      send({ type: "LOAD_FAILED" });
    }
  }, [words.data, words.isError, send]);
  const count = state.context.draft?.count ?? 0;
  return (
    <Modal title="Correct transcript text" close={() => send({ type: "CANCEL" })}>
      <div className="grid gap-3">
        <p>
          <strong>{review.request.search}</strong> → <strong>{review.request.replacement}</strong>
        </p>
        <p>Text only. Audio, video and timing stay unchanged.</p>
        <p>
          Updates all uses of each matched source word in this project. Undo restores the whole
          correction.
        </p>
        <p role="status">
          {state.matches("loading")
            ? "Finding matching words…"
            : `${count} source ${count === 1 ? "word" : "words"} to correct.`}
        </p>
        <div className="row justify-end">
          <button type="button" onClick={() => send({ type: "CANCEL" })}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!state.can({ type: "APPLY" })}
            onClick={() => send({ type: "APPLY" })}
          >
            Apply correction
          </button>
        </div>
      </div>
    </Modal>
  );
}
