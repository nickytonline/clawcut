import { useRef, useEffect } from "react";
import { Modal } from "./ui";
import { directSendKey } from "./useAgentChat";
import type { Chat } from "./useAgentChat";

function ToolSharing({ shareSpeech }: Pick<Chat["connection"], "shareSpeech">) {
  return (
    <>
      <h3>What tools can share</h3>
      <p>
        Up to eight steps can share Media IDs, types, timing, dimensions, audio flags, matches to
        your words, numeric frame checks and tool results. Mentioning Global assets allows the same
        metadata for that library.
      </p>
      <p>
        {shareSpeech === undefined
          ? "Checking transcript access…"
          : shareSpeech
            ? "Transcript access is on. This provider can request speech text and timings, including unused takes."
            : "Transcript access is off for this provider."}{" "}
        Change it in Project Settings → Transcript access.
      </p>
      <p>Footage, audio, on-screen OCR text, file paths and Global asset names stay local.</p>
    </>
  );
}

export function SharingOptions(chat: Chat) {
  const { id, project } = chat.panel;
  const { sending } = chat.session;
  const { remote, unavailable, destination, model } = chat.connection;
  const { localOnly, webChoice, composing, memory, activeSkill } = chat.intent;
  const { reference } = chat.draft;
  const { sharingOpen, notify, directSend, setDirectSend, sharing, shareNames } = chat.disclosure;
  const { setError } = chat;

  return (
    <>
      {sharingOpen && remote && !localOnly && !unavailable && (
        <Modal title="Sharing & send options" close={() => notify({ type: "CLOSE" })}>
          <div className="sharing-details">
            <h3>
              {destination} · {model}
            </h3>
            <p>
              {webChoice ? (
                <>
                  To choose a web tool, the model receives your message with the URL hidden. If no
                  tool is needed, it may also receive the editor context shown in Timeline context.
                </>
              ) : composing ? (
                <>
                  The model receives your message, canvas settings
                  {memory?.brief?.proposal && " and the full prior brief and proposal"}.
                </>
              ) : (
                <>
                  The model receives your message, clip timings, settings and notes
                  {memory && ", recent chat and edit outcomes"}
                  {activeSkill && ", skill instructions"}
                  {reference && ", and asset metadata"}.
                </>
              )}
            </p>
            <ToolSharing shareSpeech={chat.connection.shareSpeech} />
            <div className="border-t border-(--line) pt-3">
              <label className="my-1.5 flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={directSend}
                  disabled={sending}
                  onChange={(e) => {
                    notify({ type: "EDIT" });
                    setDirectSend(e.target.checked);
                    try {
                      localStorage.setItem(directSendKey, String(e.target.checked));
                    } catch {
                      setError(
                        "Couldn’t save this preference. It applies until you close the project.",
                      );
                    }
                  }}
                />
                Send without asking
              </label>

              <div className="ml-6 mb-3 text-[12px] text-(--dim)">
                Applies across projects and remote providers on this device.
              </div>
              <label className="flex flex-wrap items-center justify-between gap-2">
                Share Media names
                <select
                  className="border border-(--border)"
                  value={sharing.scope}
                  disabled={sending || sharing.pending || !id}
                  onChange={(e) => {
                    notify({ type: "EDIT" });
                    sharing.change(e.target.value);
                  }}
                >
                  <option value="off">Off</option>
                  <option value="once">This request only</option>
                  <option value="project">Always for this project</option>
                </select>
              </label>
              <div className="mt-2 text-[12px] text-(--dim)">
                This covers all project assets. “Always” includes future additions and applies to
                both remote providers on this device.
              </div>
              {sharing.error && (
                <div role="alert">
                  Couldn’t confirm the saved preference. Check it again before reopening this
                  project.
                  <button
                    type="button"
                    className="soft"
                    disabled={sharing.pending}
                    onClick={sharing.retry}
                  >
                    Retry
                  </button>
                </div>
              )}
              {shareNames && (
                <div
                  className="mt-2 max-h-24 overflow-auto rounded bg-(--field) p-2 wrap-anywhere select-text"
                  tabIndex={0}
                  role="region"
                  aria-label="Media names to share"
                >
                  {project.assets.map((asset) => asset.name).join(", ")}
                </div>
              )}
            </div>
            <div className="mt-5 flex justify-end">
              <button type="button" className="primary" onClick={() => notify({ type: "CLOSE" })}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

export function LocalContext(chat: Chat) {
  const { selected } = chat.panel;
  const { remote } = chat.connection;
  const { inspect, notify } = chat.disclosure;
  const { webChoice, clip, asset, inspecting, activeSkill, memory, composing, customEdit, prompt } =
    chat.intent;

  return (
    <>
      {!remote && inspect && (
        <Modal title="Timeline context" close={() => notify({ type: "INSPECT" })}>
          {webChoice && (
            <>
              <h3>Web tool selection</h3>
              <pre>{JSON.stringify(JSON.parse(webChoice), null, 2)}</pre>
              <h3>Editor context if no web tool is needed</h3>
            </>
          )}
          {selected && clip && (
            <p>
              Selected clip · {asset?.name ?? clip.card} · {clip.track} · {clip.id}
            </p>
          )}
          <p>
            {inspecting
              ? "This inspection stays on this device."
              : activeSkill
                ? "OpenClaw sends the text below, including skill instructions, to Ollama."
                : "Clawcut handles simple duration trims and asset placements locally. For other requests, OpenClaw sends the text below to Ollama."}{" "}
            Clawcut saves the last 100 exchanges in this project.
          </p>
          {memory && !composing ? (
            <>
              <h3>Previous actions</h3>
              <p>For reference only. Each new proposal starts from the current timeline.</p>
              <pre>{JSON.stringify(memory.previousActions, null, 2)}</pre>
              <h3>Recent discussion</h3>
              <p>Up to three turns from this chat. Edit requests appear above as outcomes only.</p>
              <pre>{JSON.stringify(memory.conversation, null, 2)}</pre>
            </>
          ) : (
            !composing && <p>This chat has no previous messages.</p>
          )}
          {customEdit && (
            <p>
              When you send, local inspection adds estimated text boxes, match flags, colors and
              motion to this request.
            </p>
          )}
          <h3>{composing ? "Video brief" : "Current request and timeline"}</h3>
          <pre>
            {JSON.stringify(
              JSON.parse(prompt),
              (key, value: unknown) =>
                key === "previousActions" || key === "conversation" ? undefined : value,
              2,
            )}
          </pre>
        </Modal>
      )}
    </>
  );
}

export function RemoteContext(chat: Chat) {
  const { selected } = chat.panel;
  const { remote } = chat.connection;
  const { localOnly, webChoice, clip, asset, prompt } = chat.intent;
  const { inspect } = chat.disclosure;
  const sharedText = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inspect) {
      sharedText.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [inspect]);

  return (
    <>
      {remote && inspect && !localOnly && (
        <div
          ref={sharedText}
          tabIndex={0}
          role="region"
          aria-label="Text shared with the provider"
          className="my-2 max-h-[min(160px,32cqh)] overflow-auto rounded bg-(--field) p-2 text-[12px] select-text"
        >
          {webChoice && (
            <>
              <h3>Web tool selection</h3>
              <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                {JSON.stringify(JSON.parse(webChoice), null, 2)}
              </pre>
              <h3>Editor context if no web tool is needed</h3>
            </>
          )}
          {selected && clip && (
            <div className="my-1 truncate text-[11px] text-(--secondary)">
              Selected locally · {asset?.name ?? clip.card} · {clip.track}
            </div>
          )}
          <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {JSON.stringify(JSON.parse(prompt), null, 2)}
          </pre>
        </div>
      )}
    </>
  );
}
