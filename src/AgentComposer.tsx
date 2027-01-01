import { subscriptions } from "./subscription-sign-in";
import { useRef, useEffect } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  ArrowUp,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Cloud,
  Clock,
  ListChecks,
  ListVideo,
  MessageSquareText,
  Plug,
  ScanSearch,
  Scissors,
  Square,
  TextQuote,
} from "lucide-react";
import { inspectClipIntent, projectAssets } from "./model";
import { searchHost } from "./domains";
import { Button } from "./ui";
import { AssetPicker, AssetReference } from "./AgentAsset";
import { promptLimit } from "./useAgentChat";
import type { Chat } from "./useAgentChat";
import { RemoteContext } from "./AgentDisclosure";

const starters = [
  { Icon: ListVideo, label: "Summarize this cut" },
  { Icon: Scissors, label: "Suggest tighter trims" },
  { Icon: MessageSquareText, label: "Review open notes" },
];
const notesPrompt =
  "Read the open notes and propose the timeline edits they request. Explain anything you can't do. Leave note statuses unchanged.";

export function ConversationStarters({
  panel: { connectMcp },
  draft: { remaining, insertPrompt },
}: Chat) {
  return (
    <div className="welcome">
      <h3>What would you like to edit?</h3>
      {starters.slice(0, 2).map(({ Icon, label }) => (
        <button
          type="button"
          className="suggest"
          key={label}
          disabled={label.length > remaining}
          onClick={() => insertPrompt(label)}
        >
          <Icon />
          {label}
        </button>
      ))}
      {connectMcp && (
        <button
          type="button"
          className="mt-4 gap-2 py-2 text-[12px] text-(--dim)"
          aria-haspopup="dialog"
          onClick={connectMcp}
        >
          <Plug /> Connect an external agent via MCP
        </button>
      )}
    </div>
  );
}

export function Composer(chat: Chat) {
  return (
    <div className="composer">
      <ComposerStatus {...chat} />
      <SharingSummary {...chat} />
      <RequestNotice {...chat} />
      <PromptInput {...chat} />
      <ComposerTools {...chat} />
      <div className="row mt-2">
        <ModelPicker {...chat} />
        <SendControls {...chat} />
      </div>

      <RemoteContext {...chat} />
      <SendConfirmation {...chat} />
    </div>
  );
}

function ComposerStatus(chat: Chat) {
  const { id, openSettings, modelPreference } = chat.panel;
  const { subscription, unavailable, remote, missingLocal, models } = chat.connection;
  const { unknownSkill, activeSkill, explicit } = chat.intent;
  const { saveChoice } = modelPreference;
  return (
    <>
      {unknownSkill && <p role="status">Unknown skill. Choose one from Prompts.</p>}
      {activeSkill && (
        <div
          role="status"
          className="mb-2 truncate text-[12px] text-(--secondary)"
          title={activeSkill.description}
        >
          {activeSkill.recipe ? "Local replay" : explicit ? "Using" : "Auto-matched"} /
          {activeSkill.name}
        </div>
      )}
      {saveChoice.isError && <p role="alert">Couldn’t save the model preference on this device.</p>}
      {subscription && unavailable && (
        <button type="button" className="context" onClick={openSettings}>
          {subscription.name} unavailable · Reconnect
        </button>
      )}
      {id && !remote && (missingLocal || models.isError || models.data?.length === 0) && (
        <button type="button" className="context" onClick={() => void models.refetch()}>
          {missingLocal ? "Model unavailable" : "Ollama unavailable"} · Retry
        </button>
      )}
    </>
  );
}

function SharingSummary(chat: Chat) {
  const { remote, unavailable, destination, shareSpeech } = chat.connection;
  const { localOnly, webChoice, composing, memory, search } = chat.intent;
  if (search) {
    return (
      <p role="status" className="mb-2 text-xs text-(--secondary)">
        {search.error ?? `Jump to the first spoken “${search.text}” on this timeline.`} No model
        request.
      </p>
    );
  }
  const { notify, shareNames, sharing } = chat.disclosure;

  return (
    <>
      {remote && !localOnly && !unavailable && (
        <button
          type="button"
          className="sharing-summary"
          aria-haspopup="dialog"
          aria-label="Sharing & send options"
          title="Sharing & send options"
          onClick={() => notify({ type: "SHARING" })}
        >
          <Cloud />
          <span>
            <strong>{destination}</strong> ·{" "}
            {webChoice
              ? "Message with URL hidden"
              : composing
                ? memory?.brief?.proposal
                  ? "Message, canvas & full prior brief and proposal"
                  : "Message & canvas"
                : "Message & timeline"}
            {shareSpeech && <b className="text-(--warning)"> · Transcript allowed</b>}
            {shareNames && <b className="text-(--warning)"> · Media names included</b>}
            {sharing.error && <b className="text-(--warning)"> · Check sharing settings</b>}
          </span>
          <ChevronRight className="ml-auto" />
        </button>
      )}
    </>
  );
}

function WebNotice({
  web,
  webChoice,
  remote,
}: Pick<Chat["intent"], "web" | "webChoice"> & { remote: boolean }) {
  return (
    <>
      {web && (
        <p className="mb-2 text-xs text-(--secondary)">
          {webChoice
            ? "The Agent can read the page, list its media or prepare one file for review. " +
              (remote ? "You’ll review any page excerpt before sharing it." : "")
            : web.name === "web_search"
              ? "The Agent will send only your search query to " + searchHost + "."
              : web.name === "import_web_asset"
                ? "The Agent will download one asset for review."
                : "The Agent will read the page without running scripts."}
        </p>
      )}
    </>
  );
}

function PauseNotice({ intent: { findPauses }, panel: { selected } }: Chat) {
  if (!findPauses) {
    return null;
  }
  const { scope } = findPauses;
  const target =
    scope === "playhead"
      ? "in the clip at the playhead"
      : scope === "timeline" || (scope === "default" && !selected)
        ? "across the video timeline"
        : "in the selection";
  return (
    <p role="status" className="mb-2 text-xs text-(--secondary)">
      Find pauses locally {target}. Review before applying. No model request.
    </p>
  );
}

function RequestNotice(chat: Chat) {
  const { id } = chat.panel;
  const { remote } = chat.connection;
  const {
    web,
    webChoice,
    extracting,
    inspecting,
    customEdit,
    composing,
    placement,
    animationMode,
  } = chat.intent;
  const { referenceId, reference, attach } = chat.draft;
  const { sending } = chat.session;

  return (
    <>
      {id && referenceId && (
        <AssetReference id={id} asset={reference} remove={() => attach()} disabled={sending} />
      )}
      <WebNotice web={web} webChoice={webChoice} remote={remote} />
      {chat.intent.timelineCuts && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Review existing video splits and trims. No model request.
        </p>
      )}
      <PauseNotice {...chat} />
      {chat.intent.transcriptEdit && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Local transcript · Review before cutting all tracks. No model request.
        </p>
      )}
      {chat.intent.transcriptCorrection && (
        <p className="text-xs text-(--secondary)">
          Correct transcript text locally · No model request · Audio stays unchanged
        </p>
      )}
      {extracting && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Local audio · Review before extracting. No model request.
        </p>
      )}
      {inspecting && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Inspect locally · Samples the selected clip for text and changes in brightness. No model
          request or timeline changes.
        </p>
      )}
      {customEdit && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Custom edit · Up to 10 seconds. Clawcut checks frames locally and sends the model text
          positions, match flags, colors and motion estimates. Images and recognized words stay
          local. The preview renders offline at 720p.
        </p>
      )}
      {composing && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          Render up to 60 seconds offline from a blank canvas or Media. Sequences using Media
          require review.{" "}
          {placement === "replace"
            ? "New footage replaces the timeline when ready. You can undo it."
            : placement === "append"
              ? "New footage appends to the timeline. You can undo it."
              : "Review before changing your timeline."}
        </p>
      )}
      {animationMode && (
        <p role="status" className="mb-2 text-xs text-(--secondary)">
          The agent can run a Python script offline on a copy of one image. Review before adding to
          Media. Up to 10 seconds.
        </p>
      )}
    </>
  );
}

function PromptInput(chat: Chat) {
  const { composer } = chat.panel;
  const { sending, requestId, prior, stopRequest } = chat.session;
  const { text, reference, changeDraft, recall } = chat.draft;
  const { send } = chat;

  return (
    <textarea
      ref={composer}
      readOnly={sending}
      aria-label="Ask the agent"
      aria-keyshortcuts={requestId ? "Escape" : "ArrowUp ArrowDown"}
      placeholder={
        reference && reference.kind !== "audio"
          ? "Try “Add this at the start for 2 seconds”"
          : prior.data?.length
            ? "Ask the agent…  ↑ for history"
            : "Ask the agent…"
      }
      value={text}
      maxLength={promptLimit}
      onChange={(e) => changeDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" && requestId && !e.nativeEvent.isComposing) {
          e.preventDefault();
          stopRequest();
          return;
        }
        if (sending || e.nativeEvent.isComposing) {
          return;
        }
        if (
          (e.key === "ArrowUp" || e.key === "ArrowDown") &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey &&
          !e.shiftKey &&
          e.currentTarget.selectionStart === e.currentTarget.selectionEnd &&
          recall(e.key === "ArrowUp" ? -1 : 1)
        ) {
          e.preventDefault();
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          send();
        }
      }}
    />
  );
}

function TimelinePrompts({ panel, draft }: Pick<Chat, "panel" | "draft">) {
  const { text, remaining, insertPrompt, referenceId } = draft;
  const hasDraft = !!text.trim() || !!referenceId;
  return (
    <>
      <div className="prompt-heading">Timeline</div>
      <Menu.Item
        disabled={!panel.reviewTimelineCuts?.open || hasDraft}
        onClick={() => insertPrompt("Review cuts")}
      >
        <ListChecks /> Review cuts
      </Menu.Item>
      <Menu.Item disabled={hasDraft} onClick={() => insertPrompt("Find pauses")}>
        <ScanSearch /> Find pauses
      </Menu.Item>
      {starters.map(({ Icon, label }) => (
        <Menu.Item
          key={label}
          disabled={label.length > remaining}
          onClick={() => insertPrompt(label)}
        >
          <Icon /> {label}
        </Menu.Item>
      ))}
      <Menu.Item
        onClick={() => insertPrompt(notesPrompt)}
        disabled={notesPrompt.length > remaining}
      >
        <MessageSquareText /> Address open notes
      </Menu.Item>
    </>
  );
}

function ComposerTools(chat: Chat) {
  const { id, selected, composer, project } = chat.panel;
  const { attach, text, remaining, changeDraft, insertPrompt } = chat.draft;
  const { asset, availableSkills, explicit, question } = chat.intent;
  const { sending } = chat.session;
  const { remote } = chat.connection;
  const { inspect, notify } = chat.disclosure;
  const canTrim = asset && asset.kind !== "image";
  const target = selected ? "the selected clip" : "the video clip at the playhead";
  const clipPrompts = [
    { Icon: ListVideo, label: "New video sequence", prompt: "Compose: " },
    ...(asset && asset.kind !== "audio"
      ? [
          { Icon: ScanSearch, label: "Inspect clip", prompt: "Inspect this clip." },
          { Icon: Clock, label: "Custom visual edit", prompt: "Edit: " },
        ]
      : []),
    ...(asset?.kind === "video"
      ? [
          {
            Icon: Clock,
            label: "Fix clipped opening",
            prompt: `Fix the clipped opening of ${target}. Hold frame 3 at the start.`,
          },
        ]
      : []),
    {
      Icon: Clock,
      label: "Keep the first 5 seconds",
      prompt: `Keep only the first 5 seconds of ${target}.`,
    },
    {
      Icon: Scissors,
      label: "Keep the first half",
      prompt: `Keep only the first half of ${target}.`,
    },
    ...(!remote
      ? [
          {
            Icon: AudioLines,
            label: "Remove dead air",
            prompt: `Remove dead air from the beginning and end of ${target}. Keep pauses in the middle.`,
          },
        ]
      : []),
  ];

  return (
    <div className="composer-tools">
      <button
        type="button"
        className="context"
        aria-label="Timeline context"
        title="Timeline context"
        aria-expanded={remote ? inspect : undefined}
        onClick={() => notify({ type: "INSPECT" })}
      >
        <ListVideo /> <span>Timeline context</span>
      </button>
      <Menu.Root>
        <Menu.Trigger className="context" aria-label="Prompts" title="Prompts" disabled={sending}>
          <TextQuote /> <span>Prompts</span>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner
            className="timeline-menu-position"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={8}
          >
            <Menu.Popup
              className="timeline-menu prompt-menu"
              aria-label="Agent prompts"
              finalFocus={composer}
            >
              {!!availableSkills.length && (
                <>
                  <div className="prompt-heading">Skills</div>
                  {availableSkills.map((item) => {
                    const draft = "/" + item.name + " " + (explicit ? question : text.trimStart());
                    return (
                      <Menu.Item
                        key={item.name}
                        disabled={draft.length > promptLimit}
                        onClick={() => {
                          changeDraft(draft);
                          composer.current?.focus();
                        }}
                      >
                        <span className="truncate">/{item.name}</span>
                      </Menu.Item>
                    );
                  })}
                  <Menu.Separator />
                </>
              )}
              <Menu.Item
                onClick={() =>
                  insertPrompt(
                    "Animate this image with a slow zoom in and pan left over five seconds.",
                  )
                }
                disabled={remaining < 70 || Boolean(text.trim())}
              >
                <ListVideo /> Animate image
              </Menu.Item>
              <Menu.Separator />
              <TimelinePrompts panel={chat.panel} draft={chat.draft} />
              <Menu.Separator />
              <div className="prompt-heading">
                {asset
                  ? (selected ? "Selected · " : "At playhead · ") + asset.name
                  : "Select a video or audio clip"}
              </div>
              {clipPrompts.map(({ Icon, label, prompt }) => (
                <Menu.Item
                  key={label}
                  disabled={
                    (!canTrim && prompt !== "Edit: " && !inspectClipIntent(prompt)) ||
                    prompt.length > remaining
                  }
                  onClick={() => insertPrompt(prompt)}
                >
                  <Icon /> {label}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {id && (
        <AssetPicker
          assets={projectAssets(project)}
          id={id}
          attach={attach}
          composer={composer}
          disabled={sending}
        />
      )}
    </div>
  );
}

function ModelPicker(chat: Chat) {
  const { id, openSettings, modelPreference } = chat.panel;
  const { sending } = chat.session;
  const { remote, model, models, catalogs, missingLocal, available, unavailable, subscription } =
    chat.connection;
  const { choice, preference, selectModel } = modelPreference;
  return (
    <div className="provider">
      <span className={remote ? "remote" : ""} />
      <select
        aria-label="Model provider"
        value={remote ? choice : model}
        onFocus={() => {
          if (id) {
            void models.refetch();
            for (const catalog of Object.values(catalogs)) {
              void catalog.refetch();
            }
          }
        }}
        disabled={sending || (!!id && preference.isPending)}
        onChange={(e) => {
          if (e.target.value === "@models") {
            openSettings();
          } else {
            selectModel(e.target.value);
          }
        }}
      >
        {(missingLocal ? (models.data ?? []) : available).map((m) => (
          <option value={m} key={m}>
            Ollama · {m}
          </option>
        ))}
        {Object.values(subscriptions).map((plan) =>
          catalogs[plan.key].data?.map((name) => {
            const value = "@" + plan.key + "/" + name;
            return (
              <option key={value} value={value}>
                {plan.name} · {name}
              </option>
            );
          }),
        )}
        {unavailable && (
          <option disabled value={choice}>
            {subscription?.name ?? "Ollama"} · {model} (unavailable)
          </option>
        )}
        <option value="@openai">OpenAI API · gpt-4.1-mini</option>
        {id && <option value="@models">Manage models…</option>}
      </select>
      <ChevronDown />
    </div>
  );
}

function SendControls(chat: Chat) {
  const { id } = chat.panel;
  const { requestId, stopping, stopRequest } = chat.session;
  const { confirming, directSend } = chat.disclosure;
  const { remote } = chat.connection;
  const { localOnly } = chat.intent;
  const { text } = chat.draft;
  const { send, waiting } = chat;

  return (
    <>
      {requestId ? (
        <Button
          label={stopping ? "Stopping request" : "Stop request"}
          title="Stop request (Esc)"
          className="stop-request"
          disabled={stopping}
          onClick={stopRequest}
        >
          <Square fill="currentColor" aria-hidden="true" />
        </Button>
      ) : (
        !confirming && (
          <Button
            label={
              id
                ? remote && !localOnly && !directSend
                  ? "Review request"
                  : "Send request"
                : "Choose a project folder to ask the agent"
            }
            variant="secondary"
            className="send"
            disabled={!text.trim() || waiting}
            onClick={() => send()}
          >
            <ArrowUp />
          </Button>
        )
      )}
    </>
  );
}

function SendConfirmation(chat: Chat) {
  const { composer } = chat.panel;
  const { destination, model } = chat.connection;
  const { confirming, notify } = chat.disclosure;
  const { send, waiting } = chat;
  const cancelReview = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) {
      cancelReview.current?.focus();
    }
  }, [confirming]);

  return (
    <>
      {confirming && (
        <div className="mt-2 border-t border-(--line) pt-2 text-[12px]">
          <div role="status" className="mb-2 [overflow-wrap:anywhere]">
            Send to {destination} · {model}?
          </div>
          <div className="flex justify-end gap-2">
            <button
              ref={cancelReview}
              type="button"
              className="soft"
              onClick={() => {
                notify({ type: "EDIT" });
                composer.current?.focus();
              }}
            >
              Cancel
            </button>
            <button type="button" className="primary" disabled={waiting} onClick={() => send(true)}>
              Send once
            </button>
          </div>
        </div>
      )}
    </>
  );
}
