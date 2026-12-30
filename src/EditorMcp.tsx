import { appearanceLabels } from "./appearance";
import { useCallback, useImperativeHandle, useState } from "react";
import type { Ref } from "react";
import type { ActorRefFrom } from "xstate";
import { useMachine, useSelector } from "@xstate/react";
import { useMcpAccessSettings } from "./settings-query";
import { access, mcpReview } from "./mcp-review";
import type { Access, Review } from "./mcp-review";
import { fps, time, visualRecipe } from "./model";
import type { Sequence } from "./sequence";
import type { Project, ExportOptions } from "./model";
import { useMcpRequests } from "./useMcpRequests";
import type { McpEditor } from "./useMcpRequests";
import { OpeningComparison } from "./OpeningComparison";
import { CompositionReview } from "./CompositionReview";
import { AudioReview } from "./AudioReview";
import { Modal } from "./ui";
import { McpSetup } from "./McpSetup";
import { suggestedIncrease } from "./render-limits";
import { AdjustRenderLimits } from "./ProjectRenderLimits";

const scope = (
  <p className="mt-2 text-xs text-(--secondary)">
    Local MCP clients on this account can create and open projects by path in every mode when the
    current project is saved. Direct access also lets them export to a local path, edit, save,
    change appearance, run commands and allow network domains without review. This session ends when
    you reopen or switch projects. Always allow covers every project on this device across restarts.
    Choose Review to revoke direct access.
  </p>
);

type McpActor = ActorRefFrom<typeof mcpReview>;

// The session-keyed bridge owns the actor. Both settings and the toolbar
// use its current snapshot, including the lock during a permission write.
export function useMcpSetup() {
  const [actor, setActor] = useState<McpActor | null>(null);
  const state = useSelector(actor ?? undefined, (snapshot) =>
    snapshot?.hasTag("accessDialog") ? snapshot : undefined,
  );
  const available = useSelector(actor ?? undefined, (snapshot) =>
    snapshot?.can({ type: "OPEN_ACCESS" }),
  );
  return {
    ref: setActor,
    connect:
      actor && available ? () => actor.send({ type: "OPEN_ACCESS", tab: "connect" }) : undefined,
    panel: actor && state ? <AccessPanel actor={actor} /> : null,
    dismissible: !state || state.can({ type: "DISMISS" }),
    close: () => actor?.send({ type: "DISMISS" }),
  };
}

function AccessPanel({ actor }: { actor: McpActor }) {
  const state = useSelector(actor, (snapshot) => snapshot);
  const { session, mode, tab, error } = state.context;
  return (
    <McpSetup
      session={session}
      tab={tab}
      setTab={(tab) => actor.send({ type: "TAB", tab })}
      saving={state.hasTag("working")}
      mode={access[mode]}
    >
      <p>
        Choose how all local MCP clients can control Clawcut. The built-in Agent has separate
        approvals.
      </p>
      <div className="grid gap-2">
        {(["review", "session", "always"] as const).map((key) => (
          <button
            key={key}
            type="button"
            className="mcp-choice"
            aria-pressed={mode === key}
            disabled={!state.can({ type: "ACCESS", mode: key })}
            onClick={() => actor.send({ type: "ACCESS", mode: key })}
          >
            <span className="w-32 shrink-0 font-semibold">{access[key]}</span>
            <span className="font-normal text-(--secondary)">
              {
                {
                  review: "Ask before applying edits and commands.",
                  session: "Allow direct control until you switch projects, reload or quit.",
                  always: "Allow direct control across projects and restarts on this device.",
                }[key]
              }
            </span>
          </button>
        ))}
      </div>
      {scope}
      {state.hasTag("working") && <p role="status">Saving MCP access…</p>}
      {error && <p role="alert">{error}</p>}
    </McpSetup>
  );
}

export function EditorMcp({ ref, ...editor }: McpEditor & { ref: Ref<McpActor> }) {
  const { session, project, revision, busy } = editor;
  const accessSettings = useMcpAccessSettings(session);
  const [state, send, actor] = useMachine(mcpReview, { input: { session, ...accessSettings } });
  useImperativeHandle(ref, () => actor, [actor]);
  const { dismiss, apply } = useMcpRequests(editor, actor);
  const { mode, pending, error } = state.context;
  const dismissible = state.can({ type: "DISMISS" });
  const working = state.hasTag("working");
  const toggle = <McpToggle state={state} send={send} />;
  if (!pending) {
    return toggle;
  }
  const { call } = pending;
  const exporting = working && call.name === "export_video";
  const stale = !exporting && (busy || revision !== pending.revision);
  const disabled = stale || working || !!error;
  function approve(next: Access, replace?: boolean) {
    if (pending && !disabled) {
      send({ type: "APPROVE", mode: next, apply: () => apply(pending, replace) });
    }
  }
  if (call.name === "propose_clip_edit" || call.name === "propose_composition") {
    return (
      <>
        {toggle}
        <ProgramReview
          state={state}
          openRenderLimits={editor.openRenderLimits}
          send={send}
          project={project}
          request={pending.request}
          call={call}
          stale={stale}
          disabled={disabled}
          approve={approve}
          dismiss={dismiss}
        />
      </>
    );
  }
  return (
    <>
      {toggle}
      <Modal title="Review MCP request" close={dismiss} dismissible={dismissible}>
        {call.name !== "set_theme" && (
          <p>
            A local client requested this change to <strong>{project.name}</strong>.
          </p>
        )}
        {pending.warning && (
          <p role="alert" className="my-3 text-(--warning)">
            {pending.warning}
          </p>
        )}
        <RequestDetails pending={pending} project={project} session={session} stale={stale} />
        <ReviewStatus error={error} stale={stale} />
        <div className="row mt-4 justify-end">
          <button className="soft" type="button" disabled={working} onClick={dismiss}>
            Dismiss
          </button>
          <button
            className="primary"
            type="button"
            disabled={disabled}
            onClick={() => void approve(mode)}
          >
            {approvalLabel(call.name, working)}
          </button>
        </div>
        {!pending.warning && call.name !== "propose_sequence" && (
          <div className="mt-4 border-t border-(--line) pt-3">
            <button
              className="soft w-full"
              type="button"
              disabled={disabled}
              onClick={() => void approve("session")}
            >
              {call.name === "request_action" ? "Run" : "Apply"} and allow for this session
            </button>
            <button
              className="soft mt-2 w-full"
              type="button"
              disabled={disabled}
              onClick={() => void approve("always")}
            >
              {call.name === "request_action" ? "Run" : "Apply"} and always allow
            </button>
            {scope}
          </div>
        )}
      </Modal>
    </>
  );
}

type McpState = ReturnType<McpActor["getSnapshot"]>;

function McpToggle({ state, send }: { state: McpState; send: McpActor["send"] }) {
  const { mode } = state.context;
  const direct = mode !== "review";
  return (
    <button
      type="button"
      className={
        "rounded-md border px-2 py-1 text-xs whitespace-nowrap " +
        (direct
          ? "border-(--border) bg-(--selected) text-(--strong)"
          : "border-(--line) text-(--secondary)")
      }
      aria-haspopup="dialog"
      title="Connect an agent or manage local MCP access"
      disabled={!state.can({ type: "OPEN_ACCESS" })}
      onClick={() => send({ type: "OPEN_ACCESS", tab: direct ? "access" : "connect" })}
    >
      MCP · {access[mode]}
    </button>
  );
}

function ReviewStatus({
  error,
  stale,
  preview,
  rendering,
}: {
  error?: string;
  stale: boolean;
  preview?: boolean;
  rendering?: boolean;
}) {
  return (
    <>
      {rendering && <p role="status">Rendering offline in OpenShell…</p>}
      {error && <p role="alert">{error}</p>}
      {stale && (
        <p role="alert">
          {preview
            ? "The editor changed or is busy. Request a fresh preview."
            : "The editor changed or is busy. Dismiss and request a fresh review."}
        </p>
      )}
    </>
  );
}

function approvalLabel(name: Review["call"]["name"], working: boolean) {
  switch (name) {
    case "export_video":
      return working ? "Exporting…" : "Export video";
    case "request_action":
      return "Run command";
    case "extract_audio":
      return working ? "Extracting audio…" : "Extract audio";
    case "propose_sequence":
      return "Append sequence";
    case "allow_domain":
      return "Allow domain";
    case "review_upload":
      return "Add to Media";
    default:
      return "Apply edits";
  }
}

function RequestDetails({
  pending,
  project,
  session,
  stale,
}: {
  pending: Review;
  project: Project;
  session: string;
  stale: boolean;
}) {
  const { call } = pending;
  switch (call.name) {
    case "propose_sequence":
      return (
        <SequenceDetails
          sequence={call.arguments}
          next={pending.next}
          startIndex={project.clips.length}
          stale={stale}
        />
      );
    case "extract_audio":
      return stale ? null : <AudioReview project={project} input={call.arguments} />;
    case "allow_domain":
      return (
        <p className="my-3 break-words">
          Allow the project agent to read HTTPS content from <strong>{call.arguments.host}</strong>
          {call.arguments.includeSubdomains ? " and all its subdomains" : " only"}? This permission
          persists until removed in Project Settings.
        </p>
      );
    case "export_video":
      return (
        pending.options && (
          <ExportDetails
            options={pending.options}
            path={call.arguments.path}
            remember={call.arguments.rememberResolution}
          />
        )
      );
    case "set_theme":
      return (
        <p>
          A local client wants to change Clawcut’s appearance to{" "}
          <strong>{appearanceLabels[call.arguments.theme]}</strong> for all projects on this device.
        </p>
      );
    case "clear_annotations":
      return (
        <p>
          Remove all notes ({project.notes.length}) and markers ({project.markers.length}). Clips
          and Media stay unchanged.
        </p>
      );
    case "review_upload":
      return <UploadDetails {...call.arguments} />;
    case "request_action":
    case "propose_edits":
      return (
        <EditDetails
          project={project}
          session={session}
          call={call}
          request={pending.request}
          stale={stale}
        />
      );
    default:
      return null;
  }
}

function SequenceDetails({
  sequence,
  next,
  startIndex,
  stale,
}: {
  sequence: Sequence;
  next?: Project;
  startIndex: number;
  stale: boolean;
}) {
  if (stale || !next) {
    return null;
  }
  const { shots, voiceId, musicId } = sequence;
  const names = new Map(next.assets.map((asset) => [asset.id, asset.name]));
  const duration = shots.reduce((sum, shot) => sum + shot.frames, 0);
  return (
    <div className="my-3 break-words">
      <strong>
        Append {shots.length} {shots.length === 1 ? "shot" : "shots"} · {time(duration)}
      </strong>
      <p>Existing clips and annotations stay in place. Undo removes the whole sequence.</p>
      {voiceId && <p>Voice · {names.get(voiceId)}</p>}
      {musicId && <p>Music · {names.get(musicId)}</p>}
      <ol className="mt-2 max-h-64 list-inside list-decimal space-y-2 overflow-auto">
        {shots.map((shot, index) => (
          <li
            key={next.clips[startIndex + index].id}
            className="rounded border border-(--line) p-2"
          >
            {"card" in shot ? (
              <>Title · {shot.card} · Fade</>
            ) : (
              <>
                {names.get(shot.assetId)} · From {time(shot.offset ?? 0)}
                {shot.muted && " · Muted"}
                {shot.fade && " · Fade"}
              </>
            )}
            {" · "}
            {shot.frames} frames
            {shot.beat && <p>Story beat · {shot.beat}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}

function ExportDetails({
  options,
  path,
  remember,
}: {
  options: ExportOptions;
  path?: string;
  remember?: boolean;
}) {
  return (
    <div className="my-3 wrap-anywhere">
      <strong>
        Export MP4 · {options.resolution} · {options.fps} fps
      </strong>
      <p className="mt-1">{path ?? "Choose the destination in the Save dialog."}</p>
      {options.formats.length > 0 && (
        <p>
          {options.formats.join(", ").toUpperCase()} from{" "}
          {options.source === "markers" ? "the imported transcript" : "local audio transcription"}
        </p>
      )}
      {remember && <p>Use {options.resolution} as the default for all projects after export.</p>}
    </div>
  );
}

function UploadDetails({
  name,
  preview,
}: Extract<Review["call"], { name: "review_upload" }>["arguments"]) {
  return (
    <figure className="my-3">
      {"thumbnail" in preview && (
        <img
          className="mx-auto max-h-40"
          src={"data:image/jpeg;base64," + preview.thumbnail}
          alt="Preview of proposed asset"
        />
      )}
      <figcaption className="break-words">
        {name}
        {"kind" in preview && (
          <>
            {" "}
            · {preview.kind} · {Number((preview.frames / fps).toFixed(2))} s
          </>
        )}
        {preview.width > 0 && (
          <>
            {" "}
            · {preview.width} × {preview.height}
          </>
        )}
      </figcaption>
    </figure>
  );
}

function EditDetails({
  project,
  session,
  call,
  request,
  stale,
}: {
  project: Project;
  session: string;
  call: Extract<Review["call"], { name: "request_action" | "propose_edits" }>;
  request: string;
  stale: boolean;
}) {
  if (call.name === "propose_edits" && !stale) {
    const { edits } = call.arguments;
    const picture = visualRecipe(edits);
    if (picture && project.clips.some((c) => c.id === picture.id && !c.card && c.asset)) {
      const opening = edits.length === 1 && edits[0].op === "holdOpening" ? edits[0] : undefined;
      return (
        <OpeningComparison
          session={session}
          project={project}
          clipId={picture.id}
          frames={opening?.frames}
          edits={edits}
        />
      );
    }
  }
  return (
    <ol className="max-h-64 space-y-2 overflow-auto break-words">
      {(call.name === "propose_edits" ? call.arguments.edits : [call.arguments]).map((item, i) => (
        <li key={request + ":" + i} className="rounded border border-(--line) p-2">
          <strong>
            {"op" in item
              ? item.op === "card"
                ? "Add title card"
                : item.op
              : item.action === "timelineCuts"
                ? "Review timeline cuts"
                : item.action}
          </strong>
          {"op" in item && item.op === "card" && (
            <p>
              {Number((item.frames / fps).toFixed(2))} seconds at the {item.position}. Voice and
              music stay in place.
            </p>
          )}
          {Object.entries(item)
            .filter(([key]) => key !== "op" && key !== "action")
            .map(([key, value]) => (
              <div key={key} className="whitespace-pre-wrap text-sm">
                {key} · {String(value)}
              </div>
            ))}
        </li>
      ))}
    </ol>
  );
}

function previewControls(state: McpState) {
  return {
    rendering: state.matches("rendering"),
    rendered: state.matches("loadingFrames") || state.matches("ready") || state.matches("applying"),
    ready: state.matches("ready"),
    renderLabel: state.matches("limited") ? "Retry preview" : "Render preview",
  };
}

function ProgramReview({
  state,
  openRenderLimits,
  send,
  project,
  request,
  call,
  stale,
  disabled,
  approve,
  dismiss,
}: {
  state: McpState;
  openRenderLimits: () => void;
  send: McpActor["send"];
  project: Project;
  request: string;
  call: Extract<Review["call"], { name: "propose_clip_edit" | "propose_composition" }>;
  stale: boolean;
  disabled: boolean;
  approve: (mode: Access, replace?: boolean) => void;
  dismiss: () => void;
}) {
  const { mode, session, sequence, error, limit } = state.context;
  const dismissible = state.can({ type: "DISMISS" });
  const working = state.hasTag("working");
  const { rendering, rendered, ready, renderLabel } = previewControls(state);
  const onReady = useCallback((ready: boolean) => send({ type: "FRAMES", ready }), [send]);
  const composing = call.name === "propose_composition";
  const { script } = call.arguments;
  const clipId = composing ? undefined : call.arguments.clipId;
  return (
    <Modal
      title={composing ? "Review sequence" : "Review custom clip edit"}
      close={dismiss}
      dismissible={dismissible}
    >
      <ProgramSummary call={call} project={project} request={request} showScenes={!sequence} />
      <details className="my-2">
        <summary>Inspect proposed code</summary>
        <pre tabIndex={0} className="max-h-40 overflow-auto text-xs">
          {script}
        </pre>
      </details>
      {rendered && clipId && !stale && (
        <OpeningComparison
          session={session}
          project={project}
          clipId={clipId}
          request={request}
          onReady={onReady}
        />
      )}
      {sequence && !stale && (
        <CompositionReview
          session={session}
          preview={sequence}
          project={project}
          disabled={disabled}
          apply={(replace) => void approve(mode, replace)}
        />
      )}
      <ReviewStatus error={error} stale={stale} preview rendering={rendering} />
      {limit?.adjustable && (
        <AdjustRenderLimits
          id={session}
          open={openRenderLimits}
          increase={stale ? undefined : suggestedIncrease(limit.resource, limit)}
          retry={(increase) => send({ type: "INCREASE", project, increase })}
        />
      )}
      <div className="row mt-4 justify-end">
        <button type="button" className="soft" disabled={working} onClick={dismiss}>
          {rendering ? "Cancel render" : "Dismiss"}
        </button>
        {sequence ? null : rendered ? (
          <button
            type="button"
            className="primary"
            disabled={!ready || disabled}
            onClick={() => void approve(mode)}
          >
            Apply edit
          </button>
        ) : (
          <button
            type="button"
            className="primary"
            disabled={stale || !state.can({ type: "PREVIEW", project })}
            onClick={() => send({ type: "PREVIEW", project })}
          >
            {renderLabel}
          </button>
        )}
      </div>
    </Modal>
  );
}

function ProgramSummary({
  call,
  project,
  request,
  showScenes,
}: {
  call: Extract<Review["call"], { name: "propose_clip_edit" | "propose_composition" }>;
  project: Project;
  request: string;
  showScenes: boolean;
}) {
  if (call.name === "propose_composition") {
    return (
      <>
        <p>
          Clawcut runs the proposed Python offline in a separate OpenShell sandbox for each scene.
        </p>
        {showScenes && (
          <SceneList scenes={call.arguments.scenes} project={project} request={request} />
        )}
        <p className="my-2 text-sm text-(--secondary)">
          Only the listed pictures go into each render. The project folder stays on this device.
        </p>
      </>
    );
  }
  const target = project.clips.find((c) => c.id === call.arguments.clipId);
  const asset = project.assets.find((a) => a.id === target?.asset);
  return (
    <>
      <p className="my-2 break-words">{call.arguments.description}</p>
      <p className="text-sm text-(--secondary)">
        A local MCP client provided a Python edit for {asset?.name}. Preview runs offline in
        OpenShell. Applying creates a 720p copy and replaces this clip only.
      </p>
    </>
  );
}

function SceneList({
  scenes,
  project,
  request,
}: {
  scenes: Extract<Review["call"], { name: "propose_composition" }>["arguments"]["scenes"];
  project: Project;
  request: string;
}) {
  return (
    <ol className="my-3 max-h-48 space-y-2 overflow-auto text-sm">
      {scenes.map((scene, index) => {
        const source = project.assets.find((a) => a.id === scene.assetId);
        const first = scene.offset ?? 0;
        return (
          <li key={request + ":" + index} className="break-words">
            <strong>
              {index + 1}. {scene.name}
            </strong>{" "}
            · {Number((scene.frames / fps).toFixed(2))}s
            <div className="text-(--secondary)">
              {source?.name ?? "Blank canvas"}
              {source?.kind === "video" &&
                ` · frames ${first}–${first + scene.frames - 1} · no source audio`}
            </div>
            {scene.caption && <div>Caption · {scene.caption}</div>}
            {scene.narration && <div>Narration · {scene.narration}</div>}
          </li>
        );
      })}
    </ol>
  );
}
