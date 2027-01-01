import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ClipboardEvent } from "react";
import { useMachine } from "@xstate/react";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "zustand";
import { time, fps } from "./model";
import {
  canReviewSpeech,
  containsGap,
  correctText,
  correctionWords,
  passage,
  replaceTranscriptText,
  timedDialogue,
  wordSelection,
} from "./transcript-edit";
import type { Passage, Word } from "./transcript-edit";
import type { Workspace } from "./useEditorWorkspace";
import { labels } from "./Transcript";
import type { TranscriptStatus } from "./Transcript";
import { isElement } from "./dom";

export function useDialogueWords({ id, revision, speech }: Workspace, enabled: boolean) {
  const version = speech.status?.version;
  return useQuery({
    queryKey: ["transcript", id, revision, version, "editing"],
    enabled: enabled && !!id && version !== undefined,
    queryFn: async () => {
      if (!id) {
        throw Error("Open a saved project.");
      }
      const result = timedDialogue.parse(
        await window.desktop.invoke("transcriptPage", { id, revision, words: true }),
      );
      if (result.revision !== revision || result.version !== version) {
        throw Error("Transcript changed");
      }
      return result.words;
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
}

export function useTranscriptEditing(workspace: Workspace, visible: boolean) {
  const { assets, preview, speech, revision, id } = workspace;
  const enabled = visible && assets.library.tab === "Transcript" && !preview.reviewing;
  const {
    data: words,
    isError,
    refetch,
  } = useDialogueWords(workspace, enabled && speech.available);
  const key = `${id}:${revision}:${speech.status?.version}`;
  const reader = useRef<HTMLDivElement>(null);
  const help = useId();
  const column = useRef<number | undefined>(undefined);
  const [state, send] = useMachine(
    wordSelection.provide({
      actions: {
        remove: ({ context, self }) => {
          const version = speech.status?.version;
          if (
            context.key !== key ||
            version === undefined ||
            !words?.[context.anchor] ||
            !words[context.focus]
          ) {
            self.send({ type: "REJECTED" });
            return;
          }
          const selected = passage(words, context.anchor, context.focus);
          if (
            workspace.removeTranscript(words, selected, {
              revision,
              version,
            })
          ) {
            self.send({
              type: "REMOVED",
              at: selected.start,
              revision: workspace.projectStore.getState().revision,
            });
          } else {
            self.send({ type: "REJECTED" });
          }
        },
        seek: ({ context }, { index }) => {
          if (context.key !== key || !words?.length) {
            return;
          }
          preview.seek(words[index]?.start ?? words.at(-1)?.end ?? 0);
        },
      },
    }),
  );
  const awaitingWords = state.matches("awaitingWords");
  useLayoutEffect(() => {
    if (awaitingWords) {
      reader.current?.focus({ preventScroll: true });
    }
  }, [awaitingWords]);
  useLayoutEffect(() => {
    if (words) {
      send({ type: "WORDS", words, key, revision });
    }
  }, [words, key, revision, send]);
  const cursor =
    state.matches("caret") && state.context.key === key ? state.context.cursor : undefined;
  const focused =
    state.matches("selected") && state.context.key === key ? state.context.focus : cursor;
  useLayoutEffect(() => {
    if (focused === undefined || !reader.current?.contains(document.activeElement)) {
      return;
    }
    const target = reader.current.querySelector<HTMLElement>(
      `[data-word="${focused}"], .script-caret`,
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  }, [focused, key, words, state]);
  const { anchor, focus } = state.context;
  const selection =
    enabled &&
    !workspace.selected &&
    (state.matches("selected") || state.matches("correcting")) &&
    state.context.key === key &&
    words?.[anchor] &&
    words[focus]
      ? passage(words, anchor, focus)
      : undefined;
  const panel = (
    <div
      className="script-editor"
      role="group"
      aria-label="Editable timeline transcript"
      aria-describedby={help}
      ref={reader}
      tabIndex={-1}
      onCopy={copySelection}
      onCut={(event) => {
        if (copySelection(event)) {
          send({ type: "REMOVE" });
        }
      }}
      onKeyDown={(event) => {
        if (
          !isElement(event.target) ||
          event.altKey ||
          (event.target !== event.currentTarget && !event.target.closest(".script-words"))
        ) {
          return;
        }
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
          event.preventDefault();
          event.stopPropagation();
          window.getSelection()?.removeAllRanges();
          navigate({ type: "SELECT_ALL", key });
          return;
        }
        const documentEdge =
          (event.ctrlKey && (event.key === "Home" || event.key === "End")) ||
          (event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown"));
        const lineEdge =
          event.key === "Home" ||
          event.key === "End" ||
          (event.metaKey && (event.key === "ArrowLeft" || event.key === "ArrowRight"));
        if (documentEdge || lineEdge) {
          column.current = undefined;
          const last =
            event.key === "End" || event.key === "ArrowDown" || event.key === "ArrowRight";
          const current = event.currentTarget.querySelector<HTMLElement>(
            `[data-word="${focused}"], .script-caret`,
          );
          const index = documentEdge
            ? last
              ? (words?.length ?? 0) - (event.shiftKey ? 1 : 0)
              : 0
            : current && lineBoundary(event.currentTarget, current, last, event.shiftKey);
          if (typeof index === "number") {
            navigate({ type: "MOVE_TO", index, extend: event.shiftKey, key });
          }
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.metaKey || event.ctrlKey) {
          if (event.key.toLowerCase() === "z") {
            reader.current?.focus({ preventScroll: true });
            column.current = undefined;
          }
          return;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
          column.current = undefined;
        }
        if (event.key === "Escape") {
          send({ type: "CLEAR" });
        } else if (event.key === "Backspace" || event.key === "Delete") {
          if (enabled && !workspace.selected && state.context.key === key) {
            send({ type: "REMOVE", backward: event.key === "Backspace" });
          }
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          navigate({
            type: "MOVE",
            delta: event.key === "ArrowLeft" ? -1 : 1,
            extend: event.shiftKey,
          });
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const current = event.currentTarget.querySelector<HTMLElement>(
            `[data-word="${focused}"], .script-caret`,
          );
          const next =
            current &&
            verticalWord(
              event.currentTarget,
              current,
              event.key === "ArrowUp" ? -1 : 1,
              column.current,
            );
          if (next) {
            column.current = next.x;
            navigate({ type: "MOVE_TO", index: next.index, extend: event.shiftKey, key });
          }
        } else {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="row justify-between">
        <h3>Edit transcript</h3>
        {speech.available && (
          <button type="button" onClick={() => workspace.command("transcript")}>
            Search &amp; settings
          </button>
        )}
      </div>
      <p id={help} className="sr-only">
        Select words with Shift and the arrow keys. Command or Control A selects the transcript.
        Delete removes the selection or next word; Backspace removes the previous word. Undo
        restores each cut. The underlined word is at the playhead.
      </p>
      {!workspace.desktop ? (
        <>
          <p>
            Edit by transcript in the desktop app. Add speech to a saved project to get started.
          </p>
          <button type="button" onClick={() => workspace.command("desktop")}>
            Open desktop instructions
          </button>
        </>
      ) : !id ? (
        <>
          <p>Save your project in a folder to transcribe recordings and edit by their words.</p>
          <button type="button" onClick={() => workspace.command("folder")}>
            Save project…
          </button>
        </>
      ) : !speech.available ? (
        <>
          <p>
            Background transcription is unavailable in this session. You can still import
            timestamped captions.
          </p>
          <button type="button" onClick={() => workspace.command("transcript")}>
            Import transcript
          </button>
        </>
      ) : preview.reviewing ? (
        <p>Show the original to edit the transcript.</p>
      ) : isError ? (
        <button type="button" onClick={() => void refetch()}>
          Unable to load words. Retry
        </button>
      ) : !speech.status || !words ? (
        <p role="status">Checking recordings…</p>
      ) : (
        <Words
          key={key}
          status={speech.status}
          words={words}
          workspace={workspace}
          selection={selection}
          cursor={cursor}
          focused={focused}
          enter={(index) => send({ type: "MOVE_TO", index, extend: false, key })}
          correcting={!!selection && state.matches("correcting")}
          clear={() => send({ type: "CLEAR" })}
          remove={state.can({ type: "REMOVE" }) ? () => send({ type: "REMOVE" }) : undefined}
          correct={state.can({ type: "CORRECT" }) ? () => send({ type: "CORRECT" }) : undefined}
          choose={(index, extend) => {
            column.current = undefined;
            reader.current?.focus({ preventScroll: true });
            if (!extend || !selection) {
              workspace.select(undefined);
              preview.seek(words[index].start);
            }
            send({ type: "SELECT", index, extend, key });
          }}
        />
      )}
    </div>
  );
  return { selection, panel };

  function navigate(event: Parameters<typeof send>[0]) {
    if (!state.can(event)) {
      return;
    }
    // A page change can unmount the focused word. Hold focus on the reader
    // until its layout effect focuses the destination in the new page.
    reader.current?.focus({ preventScroll: true });
    workspace.select(undefined);
    send(event);
  }

  function copySelection(event: ClipboardEvent) {
    if (
      !selection ||
      !words ||
      !isElement(event.target) ||
      (event.target !== event.currentTarget && !event.target.closest(".script-words"))
    ) {
      return false;
    }
    event.clipboardData.setData(
      "text/plain",
      words
        .slice(selection.first, selection.last + 1)
        .map((w) => w.text)
        .join(" "),
    );
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
}

// Keep the mounted text bounded on long recordings, with context on both
// sides of a page boundary. The same word indices survive a page change.
function Words({
  status,
  words,
  workspace,
  selection,
  correcting,
  clear,
  correct,
  remove,
  choose,
  cursor,
  focused,
  enter,
}: {
  status: TranscriptStatus;
  words: Array<Word>;
  workspace: Workspace;
  selection?: Passage;
  correcting: boolean;
  clear: () => void;
  correct?: () => void;
  remove?: () => void;
  choose: (index: number, extend: boolean) => void;
  cursor?: number;
  focused?: number;
  enter: (index: number) => void;
}) {
  const { preview, reviewTranscript, fail } = workspace;
  const ready = canReviewSpeech("editor", status);
  const active = useStore(preview.clock, (at) => {
    let lo = 0,
      hi = words.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (words[mid].start <= at) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo && words[lo - 1].end > at ? lo - 1 : ~lo;
  });
  const near = active >= 0 ? active : ~active;
  const page =
    Math.floor(
      (!preview.playing && focused !== undefined ? Math.min(focused, words.length - 1) : near) /
        160,
    ) * 160;
  const first = Math.max(0, page - 20),
    end = Math.min(words.length, page + 180);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!correcting && (!selection || preview.playing)) {
      list.current
        ?.querySelector(`[data-word="${Math.min(near, words.length - 1)}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [near, preview.playing, correcting, selection, words]);
  const previewCut = () => {
    if (ready && selection && !reviewTranscript("editor", {}, selection)) {
      fail("Finish the current operation, then select the words again.");
    }
  };
  if (!words.length) {
    return (
      <div className="grid gap-3">
        <p role="status" className="font-semibold text-(--strong)">
          {!status.total
            ? "No speech on the timeline yet"
            : ready
              ? "No speech recognized"
              : labels[status.status]}
        </p>
        {!status.total ? (
          <>
            <p>
              Add a recording with speech or a voice track to the timeline. Its audio must be
              unmuted. Silent video and Music tracks have no editable words.
            </p>
            <p>
              Clawcut transcribes speech locally. Once words appear, select them to edit your video.
            </p>
            <div className="row flex-wrap">
              <button type="button" className="soft" onClick={() => workspace.command("import")}>
                Add media
              </button>
              <button type="button" onClick={() => workspace.assets.library.changeTab("Media")}>
                Show assets
              </button>
            </div>
          </>
        ) : (
          <p>
            {ready
              ? "Processing finished without recognized words. Check the recording's audio in the viewer or use Search & settings to inspect the source."
              : status.paused || status.status === "unavailable" || status.status === "failed"
                ? "Open Search & settings to resume transcription or check what needs attention."
                : "Words appear here as recordings finish processing. Keep playback paused while transcription runs."}
          </p>
        )}
      </div>
    );
  }
  return (
    <>
      {!ready && (
        <p role="status">
          {labels[status.status]} ·{" "}
          {status.total
            ? Math.floor((100 * status.done) / status.total) + "%"
            : "No timeline dialogue"}
        </p>
      )}
      <div className="script-words" ref={list}>
        {first > 0 && (
          <button
            type="button"
            onClick={() => {
              clear();
              preview.seek(words[page - 160].start);
            }}
          >
            Earlier words
          </button>
        )}
        {words.slice(first, end).map((w, j) => {
          const i = first + j,
            prev = words[i - 1];
          const gap = prev ? w.start - prev.end : 0;
          const selected = !!selection && i >= selection.first && i <= selection.last;
          return (
            <span key={i}>
              {(!j || gap >= fps || prev.asset !== w.asset || i % 24 === 0) && (
                <span className="script-time">
                  {time(w.start)} {gap >= fps && ` · ${(gap / fps).toFixed(1)}s gap`}
                </span>
              )}
              <button
                type="button"
                data-word={i}
                data-caret={cursor === i ? true : undefined}
                tabIndex={i === (focused ?? Math.min(near, words.length - 1)) ? 0 : -1}
                aria-pressed={selected}
                aria-current={active === i ? "time" : undefined}
                title={time(w.start)}
                onFocus={() => {
                  if (focused === undefined) {
                    enter(i);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 0) {
                    e.preventDefault();
                    e.currentTarget.focus({ preventScroll: true });
                    choose(i, e.shiftKey);
                  }
                }}
                onMouseEnter={(e) => {
                  if (e.buttons === 1 && selection) {
                    choose(i, true);
                  }
                }}
                onClick={(e) => {
                  if (!e.detail) {
                    choose(i, e.shiftKey);
                  }
                }}
              >
                {w.text}
              </button>{" "}
            </span>
          );
        })}
        {cursor === words.length && (
          <button type="button" className="script-caret" aria-label="Transcript cursor at end" />
        )}
        {end < words.length && (
          <button
            type="button"
            onClick={() => {
              clear();
              preview.seek(words[page + 160].start);
            }}
          >
            Later words
          </button>
        )}
      </div>
      <div className="script-actions">
        {selection && correcting ? (
          <CorrectWord
            workspace={workspace}
            words={words}
            word={words[selection.first]}
            clear={clear}
            ready={ready}
          />
        ) : (
          <>
            {selection && (
              <>
                <p className="font-mono" role="status">
                  {time(selection.start)} – {time(selection.end)}
                </p>
                <p>Cuts all tracks</p>
                {containsGap(words, selection) && (
                  <p>
                    This selection includes a gap of at least a second, including any screen action.
                  </p>
                )}
                <div className="row flex-wrap">
                  <button
                    type="button"
                    className="soft"
                    disabled={!ready || !remove}
                    onClick={remove}
                    title="Delete selected words and close time on all tracks (Delete / Backspace)"
                  >
                    Remove from timeline
                  </button>
                  <button type="button" disabled={!ready} onClick={previewCut}>
                    Preview cut…
                  </button>
                  {correct && (
                    <button type="button" onClick={correct}>
                      Correct text
                    </button>
                  )}
                  <button type="button" onClick={clear}>
                    Clear
                  </button>
                </div>
              </>
            )}
            <FillerSearch
              key={`${selection?.first}:${selection?.last}:${workspace.selected}`}
              workspace={workspace}
              selection={selection}
              ready={ready}
            />
          </>
        )}
      </div>
    </>
  );
}

function CorrectWord({
  workspace,
  words,
  word,
  clear,
  ready,
}: {
  workspace: Workspace;
  words: Array<Word>;
  word: Word;
  clear: () => void;
  ready: boolean;
}) {
  const [all, setAll] = useState(false);
  const count = useMemo(
    () => correctionWords(workspace.p, words, word.text).length,
    [workspace.p, words, word.text],
  );
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const text = String(new FormData(event.currentTarget).get("word")).trim();
        if (!text || (!all && text === word.text)) {
          clear();
          return;
        }
        if (all && !ready) {
          return;
        }
        try {
          const next = all
            ? replaceTranscriptText(workspace.p, words, {
                search: word.text,
                replacement: text,
                scope: "timeline",
              }).next
            : correctText(workspace.p, word, text);
          if (workspace.edit(next)) {
            clear();
          }
        } catch {
          workspace.fail("Unable to save the correction. Check the word and project limits.");
        }
      }}
    >
      <label>
        Correct text only
        <input
          name="word"
          ref={focusCorrection}
          required
          maxLength={160}
          defaultValue={word.text}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              clear();
            }
          }}
        />
      </label>
      {count > 1 && !/\s/u.test(word.text) && (
        <label className="row justify-start">
          <input
            type="checkbox"
            checked={all}
            disabled={!ready}
            onChange={(event) => setAll(event.target.checked)}
          />
          All matches in transcript ({count})
        </label>
      )}
      <p>
        Text only. Updates every use of the corrected source word{all ? "s" : ""}. Audio and video
        stay unchanged.
      </p>
      <div className="row">
        <button type="submit" className="soft" disabled={all && !ready}>
          Save text
        </button>
        <button type="button" onClick={clear}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function FillerSearch({
  workspace,
  selection,
  ready,
}: {
  workspace: Workspace;
  selection?: Passage;
  ready: boolean;
}) {
  const hasSelection = !!selection || !!workspace.selected;
  const [scope, setScope] = useState(hasSelection ? "selection" : "timeline");
  return (
    <div className="row flex-wrap">
      <button
        type="button"
        disabled={!ready}
        className="soft"
        onClick={() => {
          const within = scope === "selection" ? selection : undefined;
          if (
            !workspace.reviewTranscript(
              "editor",
              within ? {} : { scope: scope === "selection" ? "selection" : "timeline" },
              undefined,
              within,
            )
          ) {
            workspace.fail("Finish the current operation before finding fillers.");
          }
        }}
      >
        Find fillers
      </button>
      <select
        aria-label="Filler search scope"
        value={scope}
        onChange={(event) => setScope(event.target.value)}
      >
        {hasSelection && (
          <option value="selection">{selection ? "Selected passage" : "Selected clips"}</option>
        )}
        <option value="timeline">Whole transcript</option>
      </select>
    </div>
  );
}

function focusCorrection(input: HTMLInputElement | null) {
  input?.focus();
  input?.select();
}

// Wrapping changes with panel width and font size. Keep the desired horizontal
// position through short lines rather than treating a paragraph as one line.
function verticalWord(root: HTMLElement, current: HTMLElement, direction: -1 | 1, column?: number) {
  const from = current.getBoundingClientRect();
  const y = from.top + from.height / 2;
  const x = column ?? from.left + from.width / 2;
  const candidates = Array.from(root.querySelectorAll<HTMLElement>("[data-word]"))
    .flatMap((word) =>
      Array.from(word.getClientRects()).map((rect) => ({
        index: Number(word.dataset.word),
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      })),
    )
    .filter((position) => direction * (position.y - y) > 2);
  const nearest = candidates.toSorted((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0];
  if (!nearest) {
    return;
  }
  const target = candidates
    .filter((p) => Math.abs(p.y - nearest.y) < 2)
    .toSorted((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
  return { index: target.index, x };
}

function lineBoundary(root: HTMLElement, current: HTMLElement, last: boolean, extend: boolean) {
  const rect = current.getBoundingClientRect();
  const y = rect.top + rect.height / 2;
  const line = Array.from(root.querySelectorAll<HTMLElement>("[data-word]")).filter((word) => {
    const r = word.getBoundingClientRect();
    return Math.abs(r.top + r.height / 2 - y) < 2;
  });
  const target = last ? line.at(-1) : line[0];
  return target ? Number(target.dataset.word) + (last && !extend ? 1 : 0) : undefined;
}
