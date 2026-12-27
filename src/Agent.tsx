import { useState } from "react";
import { ArrowDown, Bot, Settings, UserRound } from "lucide-react";
import { WebSources } from "./WebSources";
import { NetworkApproval } from "./NetworkApproval";
import { SiteApproval } from "./SiteApproval";
import { Button } from "./ui";
import { SkillDraftReview } from "./ProjectSkills";
import { ChatPicker } from "./ChatPicker";
import { useAgentChat } from "./useAgentChat";
import type { AgentProps, Chat } from "./useAgentChat";
import { Composer, ConversationStarters } from "./AgentComposer";
import { ProposalCard, ClipComparison, SequenceReview } from "./AgentProposal";
import { SharingOptions, LocalContext } from "./AgentDisclosure";
import { AdjustRenderLimits } from "./ProjectRenderLimits";

function ChatQuestion({ text }: { text: string }) {
  return (
    <>
      <div className="speaker justify-end">
        <UserRound aria-hidden="true" />
        <strong>You</strong>
      </div>
      <div className="question">{text}</div>
    </>
  );
}

function AgentLabel({ model }: { model?: string }) {
  return (
    <div className="speaker agent-speaker">
      <strong className="inline-flex items-center gap-1.5">
        <Bot aria-hidden="true" />
        Agent
      </strong>
      {model && <span className="min-w-0 wrap-anywhere">{model}</span>}
    </div>
  );
}

export function Agent(panel: AgentProps) {
  const chat = useAgentChat(panel);
  const { id, project } = panel;
  const { sending } = chat.session;
  const { attach } = chat.draft;
  const [dragging, setDragging] = useState(false);
  return (
    <aside
      className="agent pane relative"
      aria-label="Agent"
      onDragOver={(event) => {
        if (id && !sending && event.dataTransfer.types.includes("asset")) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX <= left ||
          event.clientX >= right ||
          event.clientY <= top ||
          event.clientY >= bottom
        ) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        setDragging(false);
        if (!event.dataTransfer.types.includes("asset")) {
          return;
        }
        event.preventDefault();
        const dropped = project.assets.find((a) => a.id === event.dataTransfer.getData("asset"));
        if (id && dropped && !sending) {
          attach(dropped);
        }
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-20 grid place-items-center rounded-xl border-2 border-dashed border-(--secondary) bg-(--panel) text-sm font-semibold">
          Drop to reference in chat
        </div>
      )}

      <AgentHeader {...chat} />
      <Conversation {...chat} />
      <SequenceReview {...chat} />
      <Composer {...chat} />
      <ClipComparison {...chat} />
      <SharingOptions {...chat} />
      <LocalContext {...chat} />
    </aside>
  );
}

function AgentHeader(chat: Chat) {
  const { id, sidebarTrigger, composer, layoutMenu, openSettings } = chat.panel;
  const { status, prior, inProgress } = chat.session;
  const { installing } = chat.approval;
  const { activeChat, switchChat } = chat;

  return (
    <div className="panel-title row">
      {sidebarTrigger}
      <h2>Agent</h2>
      {id && (
        <small role="status" className="truncate text-[12px] text-(--dim)" title="OpenClaw Gateway">
          {
            {
              restarting: "Restarting…",
              starting: "Starting…",
              ready: "Ready",
              thinking: "Thinking…",
              permission: "Needs permission",
              unavailable: "Unavailable",
            }[
              chat.session.network || chat.session.site
                ? "permission"
                : inProgress
                  ? "thinking"
                  : status
            ]
          }
        </small>
      )}
      <div className="ml-auto flex items-center">
        {id && (
          <ChatPicker
            history={prior.data}
            active={activeChat}
            disabled={inProgress || installing}
            onSelect={switchChat}
            composer={composer}
          />
        )}
        {layoutMenu}
        <Button label="Agent settings" onClick={openSettings}>
          <Settings />
        </Button>
      </div>
    </div>
  );
}

function Conversation(chat: Chat) {
  const { composer } = chat.panel;
  const { prior, inProgress } = chat.session;
  const { proposal } = chat.approval;
  const { text, changeDraft } = chat.draft;
  const { list, onScroll, sources, error, readingHistory, followLatest } = chat;

  return (
    <>
      <div
        ref={list}
        className="conversation"
        role="log"
        aria-label="Agent conversation"
        onScroll={onScroll}
      >
        <ChatHistory {...chat} />
        {sources && (
          <WebSources
            data={sources}
            disabled={!!text.trim() || inProgress}
            draft={(value) => {
              changeDraft(value);
              composer.current?.focus();
            }}
          />
        )}
        <CurrentRequest {...chat} />
        {prior.error && <p>Could not load project conversation.</p>}
        {error && (
          <div className="error my-2 flex flex-col items-start gap-2">
            <span role="alert">{error}</span>
            {chat.canAdjustLimits && chat.panel.id && (
              <>
                <AdjustRenderLimits
                  id={chat.panel.id}
                  open={chat.panel.openRenderLimits}
                  increase={chat.increase}
                  retry={(increase) => chat.send(false, increase)}
                />
                {!chat.increase && (
                  <span>
                    Your prompt is back in the composer. Save the limits, then send it again for a
                    new render.
                  </span>
                )}
              </>
            )}
          </div>
        )}
        {proposal && <ProposalCard {...chat} proposal={proposal} />}
      </div>
      {readingHistory && (
        <button type="button" className="latest soft" onClick={followLatest}>
          <ArrowDown /> Latest
        </button>
      )}
    </>
  );
}

function ChatHistory(chat: Chat) {
  const { project, id } = chat.panel;
  const { inProgress } = chat.session;
  const { proposal } = chat.approval;

  const { messages } = chat;

  return (
    <>
      {!messages?.length && !inProgress ? (
        <ConversationStarters {...chat} />
      ) : (
        messages?.map((m, i) => (
          <div key={m.chatId + (m.completedAt ?? i)} className="message">
            <ChatQuestion text={m.question} />
            <AgentLabel model={m.model} />
            <p>{m.answer}</p>
            {id && m.skillDraft && <SkillDraftReview id={id} draft={m.skillDraft} />}
            {m.review && proposal?.request !== m.review.request && (
              <div className="edit-record">
                <b>
                  {
                    {
                      applied: "Applied",
                      undone: "Undone",
                      dismissed: "Dismissed",
                      unapplied: "Not applied",
                    }[m.review.outcome]
                  }
                </b>
                {m.review.changes.map((change, index) => {
                  const clip = project.clips.find((c) => c.id === change.clipId);
                  const name = project.assets.find((a) => a.id === clip?.asset)?.name;
                  return (
                    <div key={m.review?.request + ":" + index}>
                      {name && name + " · "}
                      {change.description}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))
      )}
    </>
  );
}

function requestStatus(
  { stopping, activeRequest, status }: Chat["session"],
  job: Chat["approval"]["job"],
) {
  if (stopping) {
    return "Stopping…";
  }
  if (job?.phase === "running") {
    if (job.mode === "animation") {
      return job.scene
        ? "Rendering scene " + job.scene + " of " + job.count + " offline…"
        : "Rendering animation locally…";
    }
    return job.mode === "edge_silence" ? "Analyzing audio…" : "Calculating trim…";
  }
  if (job?.phase === "succeeded") {
    return "Preparing proposal…";
  }
  if (activeRequest) {
    return activeRequest.label.startsWith("Step ")
      ? activeRequest.label + "…"
      : activeRequest.label + " is working…";
  }
  return status === "starting" ? "Starting OpenClaw…" : "Reviewing timeline…";
}

function CurrentRequest(chat: Chat) {
  const { requestId, sending, sentQuestion, network, site } = chat.session;
  const { job } = chat.approval;

  return (
    <>
      {requestId && (
        <div className="message">
          {sending && sentQuestion && <ChatQuestion text={sentQuestion.question} />}
          <AgentLabel />
          {chat.panel.id && site ? (
            <SiteApproval key={site.token} id={chat.panel.id} prompt={site} />
          ) : chat.panel.id && network ? (
            <NetworkApproval key={network.token} id={chat.panel.id} prompt={network} />
          ) : (
            <p role="status">{requestStatus(chat.session, job)}</p>
          )}
        </div>
      )}
    </>
  );
}
