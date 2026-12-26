import { cardDurationWarning, fps, time } from "./model";
import { AudioReview } from "./AudioReview";
import { CompositionReview } from "./CompositionReview";
import type { Project, Reply } from "./model";
import { Modal } from "./ui";
import { OpeningComparison } from "./OpeningComparison";
import type { AgentProps, Chat } from "./useAgentChat";

const seconds = (n: number) => Number((n / fps).toFixed(2)) + "s";

type Proposal = NonNullable<Chat["approval"]["proposal"]>;

type ProposalProps = Chat & { proposal: Proposal };

function proposalTitle(proposal: Proposal) {
  if (proposal.composition) {
    return "Sequence preview";
  }
  if (proposal.animation) {
    return proposal.animation.replaceClip ? "Custom edit" : "Animation preview";
  }
  if (proposal.globalAsset) {
    return "Global asset";
  }
  if (proposal.image) {
    return "kind" in proposal.image ? "Media preview" : "Image preview";
  }
  return "Proposed changes";
}

export function ProposalCard(chat: ProposalProps) {
  const { id } = chat.panel;
  const { proposal } = chat;

  return (
    <div className="proposal">
      <h3>{proposalTitle(proposal)}</h3>
      <AnimationPreview {...chat} />
      <ProposedMedia id={id} proposal={proposal} />
      {proposal.command && (
        <p className="break-words">
          {proposal.command.action}
          {proposal.command.frame !== undefined && " · frame " + proposal.command.frame}
          {proposal.command.clipId && " · clip " + proposal.command.clipId}
        </p>
      )}
      <div className="text-(--warning)">
        {cardDurationWarning(proposal.p, proposal.next, proposal.edits)}
      </div>
      <EditDetails request={proposal.request} project={proposal.p} edits={proposal.edits} />

      <ProposalActions {...chat} />
    </div>
  );
}

function AnimationPreview(chat: ProposalProps) {
  const { id, project, selected, composer } = chat.panel;
  const { asset } = chat.intent;
  const { sentQuestion } = chat.session;
  const { installing } = chat.approval;
  const { text, changeDraft } = chat.draft;
  const { proposal } = chat;

  return (
    <>
      {proposal.animation && !proposal.animation.replaceClip && (
        <>
          <video
            className="max-h-52 w-full bg-black"
            controls
            playsInline
            preload="metadata"
            aria-label="Animation preview"
            src={`cut://${id}/animation/${proposal.animation.token}.mp4`}
          />
          <p className="break-all">
            {project.assets.find((item) => item.id === proposal.animation?.source)?.name}
          </p>
          <small>
            {seconds(proposal.animation.frames)} · {proposal.animation.width} ×{" "}
            {proposal.animation.height} · {proposal.animation.audio ? "With audio" : "Silent"} ·{" "}
            {proposal.animation.renderer} ·{" "}
            {proposal.animation.codec === "libx264" ? "CPU encoding" : "VideoToolbox"}
          </small>
          <p>Creates a new MP4. Your still and timeline stay unchanged.</p>
          {selected &&
            asset?.id === proposal.animation.source &&
            sentQuestion?.request === proposal.request && (
              <button
                type="button"
                className="soft"
                disabled={installing || Boolean(text.trim())}
                onClick={() => {
                  changeDraft(sentQuestion?.question ?? "");
                  composer.current?.focus();
                }}
              >
                Revise prompt
              </button>
            )}
        </>
      )}
    </>
  );
}

function ProposedMedia(chat: Pick<ProposalProps, "proposal"> & Pick<AgentProps, "id">) {
  const { proposal, id } = chat;

  return (
    <>
      {proposal.extraction && <AudioReview project={proposal.p} input={proposal.extraction} />}
      {proposal.globalAsset && (
        <>
          {proposal.globalAsset.kind !== "audio" && (
            <img
              className="max-h-44 max-w-full"
              alt="Global asset preview"
              src={`cut://${id}/global/${proposal.globalAsset.id}.jpg`}
            />
          )}
          <p className="wrap-anywhere">{proposal.globalAsset.name}</p>
          <small>
            {proposal.globalAsset.kind} · {seconds(proposal.globalAsset.frames)}
          </small>
        </>
      )}
      {proposal.image && (
        <>
          {"thumbnail" in proposal.image && (
            <>
              <img
                className="max-h-44 max-w-full"
                alt="Media to add to assets"
                src={"data:image/jpeg;base64," + proposal.image.thumbnail}
              />
              <p>
                {proposal.image.width} × {proposal.image.height}
              </p>
            </>
          )}
          {"kind" in proposal.image && (
            <p>
              {proposal.image.kind} · {seconds(proposal.image.frames)}
            </p>
          )}
        </>
      )}
    </>
  );
}

function ProposalActions(chat: ProposalProps) {
  const { revision, togglePreview } = chat.panel;
  const { previewing, installing, dismiss } = chat.approval;
  const { proposal } = chat;

  return (
    <>
      {proposal.revision === revision &&
        proposal.edits.some((e) => e.op === "trim" || e.op === "card" || e.op === "insert") && (
          <button type="button" className="soft" aria-pressed={previewing} onClick={togglePreview}>
            {previewing
              ? "Show original"
              : proposal.edits.some((e) => e.op === "insert")
                ? "Preview insertion"
                : proposal.edits.some((e) => e.op === "card")
                  ? "Preview title card"
                  : "Preview trim"}
          </button>
        )}
      <ApplyProposal {...chat} />
      <button type="button" disabled={installing} onClick={dismiss}>
        Dismiss
      </button>
    </>
  );
}

function installLabel(proposal: Proposal, installing: boolean) {
  if (proposal.extraction) {
    return installing ? "Extracting audio…" : "Extract audio";
  }
  return installing ? "Adding…" : "Add to assets";
}

function ApplyProposal(chat: ProposalProps) {
  const { revision, pausePlayback, review, run, edit } = chat.panel;
  const { comparisonId, compareTitle, installing, install } = chat.approval;
  const { proposal, setError } = chat;

  if (proposal.revision !== revision) {
    return <p>Timeline changed. Ask again to refresh.</p>;
  }
  if (proposal.cuts) {
    return (
      <button type="button" className="primary" onClick={chat.panel.reviewCuts}>
        Review {proposal.cuts.ranges.length} {proposal.cuts.ranges.length === 1 ? "cut" : "cuts"}
      </button>
    );
  }
  if (proposal.composition || comparisonId) {
    return (
      <button
        type="button"
        className="primary"
        onClick={() => {
          pausePlayback();
          review.send({ type: "COMPARE" });
        }}
      >
        {proposal.composition ? "Review sequence" : compareTitle}
      </button>
    );
  }
  if (proposal.command) {
    return (
      <button
        type="button"
        className="primary"
        onClick={() => {
          if (proposal.command && run(proposal.command, proposal.request)) {
            review.send({ type: "RESET" });
          }
        }}
      >
        {proposal.command.action === "seek" && proposal.command.frame !== undefined
          ? "Go to " + time(proposal.command.frame)
          : "Run command"}
      </button>
    );
  }
  if (proposal.extraction || proposal.image || proposal.animation || proposal.globalAsset) {
    return (
      <button
        className="primary"
        type="button"
        disabled={installing}
        onClick={() => install(proposal.request)}
      >
        {installLabel(proposal, installing)}
      </button>
    );
  }
  return (
    <button
      type="button"
      className="primary"
      onClick={() => {
        try {
          if (!edit(proposal.next, proposal.request)) {
            return;
          }
          review.send({ type: "RESET" });
        } catch (error_) {
          setError(String(error_));
        }
      }}
    >
      Apply edits
    </button>
  );
}

export function SequenceReview(chat: Chat) {
  const { id, revision, review, project } = chat.panel;
  const { proposal, comparing, installing, install } = chat.approval;
  const { error } = chat;

  return (
    <>
      {proposal?.composition && comparing && id && (
        <Modal
          title="Review sequence"
          close={() => {
            if (!installing) {
              review.send({ type: "CLOSE" });
            }
          }}
        >
          <CompositionReview
            session={id}
            project={project}
            preview={proposal.composition}
            disabled={proposal.revision !== revision || installing}
            apply={(replace) => install({ request: proposal.request, replace })}
          />
          {proposal.revision !== revision && (
            <p role="alert">Timeline changed. Ask again to refresh.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className="soft mt-2"
            disabled={installing}
            onClick={() => review.send({ type: "CLOSE" })}
          >
            Keep editing
          </button>
        </Modal>
      )}
    </>
  );
}

export function ClipComparison(chat: Chat) {
  const { id, revision, review, composer, edit } = chat.panel;
  const {
    comparisonId,
    proposal,
    comparing,
    compareTitle,
    installing,
    opening,
    onFrames,
    addMedia,
    comparisonReady,
    install,
  } = chat.approval;
  const { text, changeDraft } = chat.draft;
  const { sentQuestion } = chat.session;

  return (
    <>
      {id && comparisonId && proposal && comparing && proposal.revision === revision && (
        <Modal
          title={compareTitle}
          close={() => {
            if (!installing) {
              review.send({ type: "CLOSE" });
            }
          }}
        >
          <OpeningComparison
            session={id}
            project={proposal.p}
            clipId={comparisonId}
            frames={opening?.frames}
            edits={proposal.edits}
            request={proposal.animation?.replaceClip ? proposal.request : undefined}
            onReady={onFrames}
          />
          {addMedia.isError && <p role="alert">This render is unavailable. Try the edit again.</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              className="soft"
              disabled={installing}
              onClick={() => {
                review.send({ type: "CLOSE" });
                if (
                  proposal.animation?.replaceClip &&
                  !text &&
                  sentQuestion?.request === proposal.request
                ) {
                  const original = sentQuestion.question;
                  changeDraft(/^edit:/i.test(original) ? original : "Edit: " + original);
                }
                composer.current?.focus();
              }}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="primary"
              disabled={installing || (!!proposal.animation?.replaceClip && !comparisonReady)}
              onClick={() => {
                if (proposal.animation?.replaceClip) {
                  install(proposal.request);
                  return;
                }
                if (edit(proposal.next, proposal.request)) {
                  review.send({ type: "RESET" });
                }
              }}
            >
              Apply change
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

// Steps can repeat within a proposal. Their order is fixed for the lifetime of its request.

function EditDetails({
  request,
  project,
  edits,
}: {
  request: string;
  project: Project;
  edits: Reply["edits"];
}) {
  const positions = new Map(project.clips.map((clip, index) => [clip.id, index]));
  const assets = new Map(project.assets.map((asset) => [asset.id, asset]));
  const hasAudioTracks = project.clips.some((item) => item.track !== "video");
  return edits.map((e, i) => {
    const key = request + ":" + i;
    const c = "id" in e ? (positions.get(e.id) ?? -1) : -1;
    const clip = project.clips[c];
    if (e.op === "holdOpening") {
      return (
        <div key={key} className="trim-detail">
          <strong className="break-all">{clip?.asset && assets.get(clip.asset)?.name}</strong>
          <b>
            {e.frames
              ? "Hold frame " + e.frames + " · " + seconds(e.frames)
              : "Restore original opening"}
          </b>
          <small>Picture only. Audio and duration stay unchanged.</small>
        </div>
      );
    }
    if (e.op === "insert") {
      const source = assets.get(e.asset);
      return (
        <div key={key} className="trim-detail">
          <strong className="break-all">{source?.name}</strong>
          <b>
            Insert at {e.position} · {seconds(e.frames)}
          </b>
          <small>Existing clips are kept. Voice and music stay in place.</small>
        </div>
      );
    }
    if (e.op === "card") {
      return (
        <div key={key} className="trim-detail">
          <strong className="break-words">{e.text}</strong>
          <b>
            Title card at {e.position} · {seconds(e.frames)}
          </b>
          <small>Existing video shifts. Voice and music stay in place.</small>
        </div>
      );
    }
    if (e.op === "trim" && clip) {
      const asset = clip.asset ? assets.get(clip.asset) : undefined;
      return (
        <div key={key} className="trim-detail">
          <strong>{asset?.name ?? "Clip " + (c + 1)}</strong>
          <b>
            {seconds(clip.frames)} → {seconds(e.frames)}
          </b>
          <small>
            Keep {time(e.offset)} – {time(e.offset + e.frames)} · {e.frames} frames
          </small>
          <small>
            {e.frames > clip.frames
              ? "Restore " +
                seconds(e.frames - clip.frames) +
                (e.offset < clip.offset ? " at the start" : " at the end")
              : "Remove " +
                seconds(e.offset - clip.offset) +
                " from start · " +
                seconds(clip.offset + clip.frames - e.offset - e.frames) +
                " from end"}
          </small>
          {!clip.card && clip.track === "video" && hasAudioTracks && (
            <small>Following video shifts. Voice and music stay in place.</small>
          )}
        </div>
      );
    }
    return (
      <p key={key}>
        {c >= 0 ? "Clip " + (c + 1) + " · " : ""}
        {e.op} ·{" "}
        {Object.entries(e)
          .filter(([k]) => k !== "op")
          .map(([k, v]) => (k === "id" && c >= 0 ? "" : k + " " + String(v)))
          .join(" ")}
      </p>
    );
  });
}
