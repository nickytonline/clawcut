import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  allowDomain,
  clearAnnotations,
  openProject,
  createProject,
  editorCall,
  proposeComposition,
  proposeClipEdit,
} from "./editor-tools";
import {
  projectSchema,
  applyRenderedClip,
  compile,
  assetSchema,
  imagePreview,
  fps,
  prepareReply,
  validAction,
  visualRecipe,
} from "./model";
import type { Project, EditorAction } from "./model";
import { OpeningComparison } from "./OpeningComparison";
import { CompositionReview } from "./CompositionReview";
import { compositionPreview } from "./composition";
import type { CompositionPreview } from "./composition";
import { Modal } from "./ui";

const packet = z.strictObject({
  request: z.uuid(),
  session: z.uuid(),
  revision: z.uuid().optional(),
  call: z.union([
    editorCall,
    proposeComposition,
    proposeClipEdit,
    clearAnnotations,
    allowDomain,
    openProject,
    createProject,
    z.strictObject({
      name: z.literal("review_upload"),
      arguments: z.strictObject({
        name: assetSchema.shape.name,
        preview: z.union([
          imagePreview,
          imagePreview.extend({ kind: z.literal("video"), frames: assetSchema.shape.frames }),
          z.strictObject({
            kind: z.literal("audio"),
            frames: assetSchema.shape.frames,
            width: z.literal(0),
            height: z.literal(0),
          }),
        ]),
        expires: z.int(),
      }),
    }),
  ]),
});
type Review = {
  revision: string;
  request: string;
  call: Exclude<z.infer<typeof packet>["call"], { name: "get_editor_state" }>;
  next?: Project;
};

const access = {
  review: "Review",
  session: "This session",
  always: "Always allow",
};
type Access = keyof typeof access;

const scope = (
  <p className="mt-2 text-xs text-zinc-300">
    All local MCP clients on your account can open saved projects by path, edit, save, run commands
    and allow network domains without review. This session ends when you reopen or switch projects.
    Always allow covers every project on this Mac across restarts. Choose Review in the MCP toolbar
    menu to turn it off.
  </p>
);

export function EditorMcp({
  session,
  project,
  revision,
  at,
  selected,
  busy,
  edit,
  run,
  openByPath,
  newProject,
  unsaved,
}: {
  session: string;
  revision: string;
  project: Project;
  at: number;
  selected?: string;
  busy: boolean;
  edit: (next: Project) => boolean;
  run: (command: EditorAction) => void;
  openByPath: (path: string) => Promise<string>;
  newProject: () => void;
  unsaved: boolean;
}) {
  const client = useQueryClient();
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<Access>("review");
  const [choosing, setChoosing] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Review>();
  const [rendering, setRendering] = useState(false);
  const [sequence, setSequence] = useState<CompositionPreview>();
  const [rendered, setRendered] = useState(false);
  const [ready, setReady] = useState(false);
  const previewRequest = useRef<string | undefined>(undefined);
  const occupied = useRef(false);
  const current = useRef<string | undefined>(undefined);
  const direct = mode !== "review";
  useLayoutEffect(() => {
    current.current = busy ? undefined : revision;
    return () => {
      current.current = undefined;
    };
  }, [revision, busy]);
  useLayoutEffect(() => {
    let active = true;
    void window.desktop
      .invoke("settings")
      .then((value) => {
        if (active && z.object({ mcpAlways: z.literal(true) }).safeParse(value).success) {
          setMode("always");
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [session]);
  useLayoutEffect(() => {
    if (pending?.call.name !== "review_upload") {
      return;
    }
    const timeout = setTimeout(
      () => setError("Media review expired. Request a new import."),
      Math.max(0, pending.call.arguments.expires - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [pending]);

  function dismiss() {
    if (working) {
      return;
    }
    if (
      pending?.call.name === "propose_clip_edit" ||
      pending?.call.name === "propose_composition"
    ) {
      setSequence(undefined);
      previewRequest.current = undefined;
      setRendering(false);
      setRendered(false);
      setReady(false);
      void window.desktop
        .invoke("dismissClipEdit", { id: session, request: pending.request })
        .catch(() => {});
    }
    if (pending?.call.name === "review_upload") {
      void window.desktop
        .invoke("dismissMcpUpload", { id: session, request: pending.request })
        .catch(() => {});
    }
    occupied.current = false;
    setPending(undefined);
    setChoosing(false);
    setError("");
  }

  async function changeAccess(next: Access) {
    setError("");
    if ((next === "always") !== (mode === "always")) {
      setWorking(true);
      try {
        const allow = next === "always";
        const result = await window.desktop.invoke("setMcpAlways", { id: session, allow });
        if (result !== allow) {
          throw Error();
        }
      } catch {
        setChoosing(true);
        setError("Could not save MCP access. Your previous setting still applies.");
        return;
      } finally {
        setWorking(false);
      }
    }
    setMode(next);
    setChoosing(false);
  }

  async function renderClip(item: Review) {
    if (
      (item.call.name !== "propose_clip_edit" && item.call.name !== "propose_composition") ||
      previewRequest.current
    ) {
      return;
    }
    previewRequest.current = item.request;
    setRendering(true);
    try {
      const composing = item.call.name === "propose_composition";
      const value = await window.desktop.invoke(
        composing ? "previewComposition" : "previewClipEdit",
        {
          id: session,
          project,
          request: item.request,
          edit: item.call.arguments,
        },
      );
      if (previewRequest.current === item.request) {
        if (composing) {
          setSequence(compositionPreview.parse(value));
        } else {
          setRendered(z.literal(true).parse(value));
        }
      }
    } catch {
      if (previewRequest.current === item.request) {
        setError(
          "Couldn’t prepare this edit. Check OpenShell or ask the client for a revised edit.",
        );
      }
    } finally {
      if (previewRequest.current === item.request) {
        setRendering(false);
      }
    }
  }
  async function apply(item: Review, replace?: boolean) {
    if (item.call.name === "allow_domain") {
      const status = z
        .enum(["already_allowed", "applied"])
        .parse(
          await window.desktop.invoke("allowDomain", { id: session, rule: item.call.arguments }),
        );
      void client.invalidateQueries({ queryKey: ["projectSettings", session] });
      void client.invalidateQueries({ queryKey: ["agentStatus", session] });
      return { status };
    }
    let next = item.next;
    if (item.call.name === "propose_composition") {
      next = projectSchema.parse(
        await window.desktop.invoke("addAnimation", {
          id: session,
          project,
          request: item.request,
          replace,
        }),
      );
    }
    if (item.call.name === "propose_clip_edit") {
      const asset = assetSchema.parse(
        await window.desktop.invoke("addAnimation", {
          id: session,
          request: item.request,
          project,
        }),
      );
      next = applyRenderedClip(project, item.call.arguments.clipId, asset);
    }
    let assetId: string | undefined;
    if (item.call.name === "review_upload") {
      const asset = assetSchema.parse(
        await window.desktop.invoke("addMcpUpload", {
          id: session,
          request: item.request,
          revision: item.revision,
        }),
      );
      assetId = asset.id;
      next = { ...project, assets: [...project.assets, asset] };
    }
    if (current.current !== item.revision) {
      throw Error("Editor changed");
    }
    // Commit before replying so the next read observes the new revision.
    flushSync(() => {
      if (item.call.name === "request_action") {
        run(item.call.arguments);
      } else if (!next || !edit(next)) {
        throw Error("Edit unavailable");
      }
    });
    return item.call.name === "request_action"
      ? { status: "dispatched" }
      : assetId
        ? { status: "applied", assetId }
        : { status: "applied" };
  }

  useLayoutEffect(() =>
    window.desktop?.onEditorCall?.((message) => {
      const parsed = packet.safeParse(message);
      if (!parsed.success || parsed.data.session !== session) {
        return;
      }
      const { request, revision: expected, call } = parsed.data;
      const respond = (value: object) =>
        void window.desktop.invoke("editorResult", { id: session, request, value }).catch(() => {});
      if (call.name === "get_editor_state") {
        respond({ revision, project, at, selected, direct, unsaved });
        return;
      }
      if (expected !== revision) {
        respond({ error: "stale" });
        return;
      }
      if (occupied.current || busy || choosing || working || loading) {
        respond({ error: "busy" });
        return;
      }
      try {
        let next: Project | undefined;
        if (call.name === "propose_composition") {
          if (project.assets.length + call.arguments.scenes.length > 500) {
            respond({ error: true });
            return;
          }
        } else if (call.name === "propose_clip_edit") {
          const clip = compile(project).clips.find((c) => c.id === call.arguments.clipId);
          if (
            !clip ||
            (clip.kind !== "image" && clip.kind !== "video") ||
            clip.frames > 300 ||
            project.assets.length >= 500
          ) {
            respond({ error: true });
            return;
          }
        } else if (call.name === "propose_edits") {
          const proposal = prepareReply(project, { answer: "Review", edits: call.arguments.edits });
          if (!proposal.changes.length) {
            respond({ error: true });
            return;
          }
          next = proposal.next;
          call.arguments.edits = proposal.response.edits.filter((e) => e.op !== "insert");
        } else if (call.name === "open_project") {
          if (unsaved) {
            respond({ error: "unsaved" });
            return;
          }
          if (direct) {
            occupied.current = true;
            void openByPath(call.arguments.path)
              .then(
                (id) =>
                  window.desktop.invoke("editorResult", {
                    id,
                    request,
                    value: { status: "opened" },
                  }),
                () => respond({ error: "open" }),
              )
              .catch(() => {})
              .finally(() => {
                occupied.current = false;
              });
            return;
          }
        } else if (call.name === "create_project") {
          if (direct) {
            // Reply in the current session before a picker can switch projects.
            occupied.current = true;
            void window.desktop
              .invoke("editorResult", {
                id: session,
                request,
                value: { status: "dispatched" },
              })
              .then(() => {
                if (current.current === revision) {
                  newProject();
                }
              })
              .catch(() => {})
              .finally(() => {
                occupied.current = false;
              });
            return;
          }
        } else if (call.name === "clear_annotations") {
          if (!project.notes.length && !project.markers.length) {
            respond({ error: true });
            return;
          }
          next = { ...project, notes: [], markers: [] };
        } else if (
          call.name === "request_action"
            ? !validAction(project, call.arguments)
            : call.name === "review_upload" && project.assets.length >= 500
        ) {
          respond({ error: true });
          return;
        }
        const item = { call, next, revision, request };
        occupied.current = true;
        if (direct && call.name !== "propose_clip_edit" && call.name !== "propose_composition") {
          void apply(item)
            .then(respond, () =>
              respond({ error: call.name === "allow_domain" ? "network" : true }),
            )
            .finally(() => {
              occupied.current = false;
            });
          return;
        }
        setPending(item);
        respond({ status: "pending_review" });
      } catch {
        respond({ error: true });
      }
    }),
  );
  const toggle = (
    <button
      type="button"
      className={
        "rounded-md border px-2 py-1 text-xs whitespace-nowrap " +
        (direct ? "border-zinc-400 bg-zinc-700 text-white" : "border-zinc-700 text-zinc-300")
      }
      aria-haspopup="dialog"
      title="Local MCP access"
      disabled={working || loading}
      onClick={() => setChoosing(true)}
    >
      MCP · {access[mode]}
    </button>
  );
  if (!pending) {
    return (
      <>
        {toggle}
        {choosing && (
          <Modal title="Local MCP access" close={dismiss}>
            <p>Review each request or give local clients direct control.</p>
            {scope}
            {error && <p role="alert">{error}</p>}
            <div className="row mt-4">
              {(["review", "session", "always"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  className="soft"
                  aria-pressed={mode === key}
                  disabled={working}
                  onClick={() => void changeAccess(key)}
                >
                  {access[key]}
                </button>
              ))}
            </div>
          </Modal>
        )}
      </>
    );
  }
  const { call } = pending;
  const stale = busy || revision !== pending.revision;
  if (call.name === "open_project") {
    return (
      <>
        {toggle}
        <Modal title="Open project?" close={dismiss}>
          <p>A local MCP client wants to switch to this project folder.</p>
          <p className="my-2 break-all">{call.arguments.path}</p>
          {stale && <p role="alert">The editor changed or is busy. Request a fresh review.</p>}
          {error && <p role="alert">{error}</p>}
          <div className="row mt-4 justify-end">
            <button type="button" className="soft" disabled={working} onClick={dismiss}>
              Dismiss
            </button>
            <button
              type="button"
              className="primary"
              disabled={stale || working || unsaved}
              onClick={() => {
                setWorking(true);
                void openByPath(call.arguments.path).catch(() => {
                  setError("Could not open this project. Check the folder and project.json.");
                  setWorking(false);
                });
              }}
            >
              Open project
            </button>
          </div>
        </Modal>
      </>
    );
  }
  if (call.name === "create_project") {
    return (
      <>
        {toggle}
        <Modal title="Create a new project?" close={dismiss}>
          <p>
            A local MCP client requested a new project. Choose or create an empty folder. Its name
            becomes the project name.
          </p>
          {unsaved && (
            <p className="mt-2">
              You’ll be asked whether to save changes to <strong>{project.name}</strong> before
              choosing a folder.
            </p>
          )}
          {stale && <p role="alert">The editor changed or is busy. Request a fresh review.</p>}
          <div className="row mt-4 justify-end">
            <button type="button" className="soft" onClick={dismiss}>
              Dismiss
            </button>
            <button
              type="button"
              className="primary"
              disabled={stale}
              onClick={() => {
                dismiss();
                newProject();
              }}
            >
              {unsaved ? "Continue…" : "Choose folder…"}
            </button>
          </div>
        </Modal>
      </>
    );
  }
  const disabled = stale || working || !!error;
  async function approve(next: Access, replace?: boolean) {
    if (!pending || disabled) {
      return;
    }
    setWorking(true);
    try {
      await apply(pending, replace);
      setSequence(undefined);
      previewRequest.current = undefined;
      setRendered(false);
      setReady(false);
      occupied.current = false;
      setPending(undefined);
      await changeAccess(next);
    } catch {
      setError("Could not apply this request. Dismiss it and try again.");
    } finally {
      setWorking(false);
    }
  }
  if (call.name === "propose_clip_edit" || call.name === "propose_composition") {
    const composing = call.name === "propose_composition";
    const { script } = call.arguments;
    const clipId = composing ? undefined : call.arguments.clipId;
    const target = project.clips.find((c) => c.id === clipId);
    const asset = project.assets.find((a) => a.id === target?.asset);
    return (
      <>
        {toggle}
        <Modal title={composing ? "Review sequence" : "Review custom clip edit"} close={dismiss}>
          {composing ? (
            <p>
              A local MCP client proposes {call.arguments.scenes.length} new clips. Clawcut runs the
              supplied Python offline in OpenShell.
            </p>
          ) : (
            <>
              <p className="my-2 break-words">{call.arguments.description}</p>
              <p className="text-sm text-zinc-300">
                A local MCP client provided a Python edit for {asset?.name}. Preview runs offline in
                OpenShell. Applying creates a 720p copy and replaces this clip only.
              </p>
            </>
          )}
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
              request={pending.request}
              onReady={setReady}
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
          {rendering && <p role="status">Rendering offline…</p>}
          {error && <p role="alert">{error}</p>}
          {stale && <p role="alert">The editor changed or is busy. Request a fresh preview.</p>}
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
                disabled={stale || rendering || !!error}
                onClick={() => void renderClip(pending)}
              >
                Render preview
              </button>
            )}
          </div>
        </Modal>
      </>
    );
  }
  const opening =
    call.name === "propose_edits" &&
    call.arguments.edits.length === 1 &&
    call.arguments.edits[0].op === "holdOpening"
      ? call.arguments.edits[0]
      : undefined;
  const picture = call.name === "propose_edits" ? visualRecipe(call.arguments.edits) : undefined;
  return (
    <>
      {toggle}
      <Modal title="Review MCP request" close={dismiss}>
        <p>
          A local client requested this change to <strong>{project.name}</strong>.
        </p>
        {picture &&
        project.clips.some((c) => c.id === picture.id && c.asset) &&
        call.name === "propose_edits" &&
        !stale ? (
          <OpeningComparison
            session={session}
            project={project}
            clipId={picture.id}
            frames={opening?.frames}
            edits={call.arguments.edits}
          />
        ) : call.name === "allow_domain" ? (
          <p className="my-3 break-words">
            Allow the project agent to read HTTPS content from{" "}
            <strong>{call.arguments.host}</strong>
            {call.arguments.includeSubdomains ? " and all its subdomains" : " only"}? This
            permission persists until removed in Project Settings. Changing it restarts the agent.
          </p>
        ) : call.name === "clear_annotations" ? (
          <p>
            Remove all notes ({project.notes.length}) and markers ({project.markers.length}). Clips
            and Media stay unchanged.
          </p>
        ) : call.name === "review_upload" ? (
          <figure className="my-3">
            {"thumbnail" in call.arguments.preview && (
              <img
                className="mx-auto max-h-40"
                src={"data:image/jpeg;base64," + call.arguments.preview.thumbnail}
                alt="Preview of proposed asset"
              />
            )}
            <figcaption className="break-words">
              {call.arguments.name}
              {"kind" in call.arguments.preview && (
                <>
                  {" "}
                  · {call.arguments.preview.kind} ·{" "}
                  {Number((call.arguments.preview.frames / fps).toFixed(2))} s
                </>
              )}
              {call.arguments.preview.width > 0 && (
                <>
                  {" "}
                  · {call.arguments.preview.width} × {call.arguments.preview.height}
                </>
              )}
            </figcaption>
          </figure>
        ) : (
          <ol className="max-h-64 space-y-2 overflow-auto break-words">
            {(call.name === "propose_edits" ? call.arguments.edits : [call.arguments]).map(
              (item, i) => (
                <li key={i} className="rounded border border-zinc-700 p-2">
                  <strong>
                    {"op" in item ? (item.op === "card" ? "Add title card" : item.op) : item.action}
                  </strong>
                  {"op" in item && item.op === "card" && (
                    <p>
                      {Number((item.frames / fps).toFixed(2))} seconds at the {item.position}. Voice
                      and music stay in place.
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
              ),
            )}
          </ol>
        )}
        {error && <p role="alert">{error}</p>}
        {stale && (
          <p role="alert">The editor changed or is busy. Dismiss and request a fresh review.</p>
        )}
        <div className="row mt-4 justify-end">
          <button className="soft" type="button" onClick={dismiss}>
            Dismiss
          </button>
          <button
            className="primary"
            type="button"
            disabled={disabled}
            onClick={() => void approve("review")}
          >
            {call.name === "request_action"
              ? "Run command"
              : call.name === "allow_domain"
                ? "Allow domain"
                : call.name === "review_upload"
                  ? "Add to Media"
                  : "Apply edits"}
          </button>
        </div>
        <div className="mt-4 border-t border-zinc-700 pt-3">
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
      </Modal>
    </>
  );
}
