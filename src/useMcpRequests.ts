import { currentAppearance, setAppearance } from "./appearance";
import type { RefObject } from "react";
import type { renderSettings } from "./render-limits";
import type { CutControls, TranscriptRequest, TranscriptCorrection } from "./editor-tools";
import type { InputFrom } from "xstate";
import type { textCorrection } from "./transcript-edit";
import type { VideoFormat } from "./video-export";
import type { Playhead } from "./TimelinePreview";
import type { ActorRefFrom } from "xstate";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { useEditorMcpBridge } from "./useEditorMcpBridge";
import type { mcpReview, Review } from "./mcp-review";
import { prepareMcpReview } from "./prepareMcpReview";
import {
  projectSchema,
  applyRenderedClip,
  assetSchema,
  compile,
  pauseTargets,
  samePauseTargets,
} from "./model";
import { cutProject } from "./cut-review";
import type { PauseSource } from "./editor-dialog";
import type { Project, EditorAction, ExportOptions, ExportResolution } from "./model";

export type McpEditor = {
  session: string;
  revision: string;
  project: Project;
  clock: Playhead;
  selected?: string;
  batch?: Array<string>;
  cutControls?: RefObject<CutControls | null>;
  reviewCuts?: (target: PauseSource) => void;
  reviewTranscript?: (request: TranscriptRequest) => boolean;
  correctTranscript?: (
    request: TranscriptCorrection,
    direct: boolean,
    complete?: InputFrom<typeof textCorrection>["complete"],
  ) => boolean;
  openRenderLimits: () => void;
  busy: boolean;
  edit: (next: Project) => boolean;
  run: (command: EditorAction) => void;
  preferredResolution: ExportResolution;
  exportDialog?: VideoFormat;
  exportSettingsPending?: boolean;
  exportVideo: (
    options: ExportOptions,
    remember: boolean,
    mcp?: { request: string; revision: string },
  ) => Promise<object>;
  switchByPath: (path: string, action: "open" | "create", request: string) => Promise<string>;
  unsaved: boolean;
};

export function useMcpRequests(editor: McpEditor, actor: ActorRefFrom<typeof mcpReview>) {
  const {
    session,
    revision,
    project,
    clock,
    selected,
    busy,
    edit,
    run,
    preferredResolution,
    exportVideo,
    switchByPath,
    unsaved,
  } = editor;
  const { send } = actor;
  const client = useQueryClient();

  function currentLimit() {
    const { limit, pending } = actor.getSnapshot().context;
    if (busy || pending?.revision !== revision) {
      return;
    }
    // A custom save supersedes the shortcut even if the timeline hasn't moved.
    if (limit?.adjustable && limit.nextFileMiB) {
      const saved = client.getQueryData<z.infer<typeof renderSettings>>(["renderLimits", session]);
      if (
        saved &&
        (saved.limits.fileMiB !== limit.limitMiB || saved.limits.memoryMiB < limit.nextFileMiB)
      ) {
        return;
      }
    }
    return limit;
  }

  function dismiss() {
    const state = actor.getSnapshot();
    const { pending } = state.context;
    if (!state.can({ type: "DISMISS" })) {
      return;
    }
    if (
      pending?.call.name === "propose_clip_edit" ||
      pending?.call.name === "propose_composition"
    ) {
      void window.desktop
        .invoke("dismissClipEdit", { id: session, request: pending.request })
        .catch(() => {});
    }
    if (pending?.call.name === "export_video" && pending.call.arguments.path) {
      void window.desktop
        .invoke("dismissMcpExport", { id: session, request: pending.request })
        .catch(() => {});
    }
    if (pending?.call.name === "review_upload") {
      void window.desktop
        .invoke("dismissMcpUpload", { id: session, request: pending.request })
        .catch(() => {});
    }
    send({ type: "DISMISS" });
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
    if (item.call.name === "extract_audio") {
      next = projectSchema.parse(
        await window.desktop.invoke("extractAudio", {
          id: session,
          project,
          input: item.call.arguments,
        }),
      );
    }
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
    if (!isCurrent(item.revision)) {
      throw Error("Editor changed");
    }
    if (item.call.name === "export_video" && item.options) {
      return exportVideo(
        item.options,
        !!item.call.arguments.rememberResolution,
        item.call.arguments.path ? { request: item.request, revision: item.revision } : undefined,
      );
    }
    if (item.call.name === "set_theme") {
      setAppearance(item.call.arguments.theme);
      return { status: "applied" };
    }
    if (item.call.name === "request_action") {
      run(item.call.arguments);
    } else if (!next || !edit(next)) {
      throw Error("Edit unavailable");
    }
    await afterCommit();
    return item.call.name === "request_action"
      ? { status: "dispatched" }
      : assetId
        ? { status: "applied", assetId }
        : { status: "applied" };
  }

  const { isCurrent, afterCommit } = useEditorMcpBridge({
    session,
    revision,
    busy,
    read: () => ({
      project,
      at: clock.getState(),
      selected,
      batch: editor.batch,
      cutReview: editor.cutControls?.current?.status,
      renderLimit: currentLimit(),
      direct: actor.getSnapshot().context.mode !== "review",
      unsaved,
      theme: currentAppearance(),
      preferredResolution,
      exportDialog: editor.exportDialog,
      exportSettingsPending: editor.exportSettingsPending,
    }),
    dispatch(call, request, respond) {
      const current = actor.getSnapshot();
      if (call.name === "open_render_limits") {
        const limit = currentLimit();
        if (!limit?.adjustable || limit.id !== call.arguments.failureId) {
          respond({ status: "review_changed" });
          return;
        }
        if (call.increase) {
          const event = { type: "INCREASE", project, increase: call.increase } as const;
          if (!current.can(event)) {
            respond({ status: "review_changed" });
            return;
          }
          send(event);
          respond({ status: "retrying" });
          return;
        }
        editor.openRenderLimits();
        respond({ status: "dispatched" });
        return;
      }
      if (!current.matches("idle")) {
        respond({ error: "busy" });
        return;
      }
      try {
        if (call.name === "control_cut_review") {
          const controls = editor.cutControls?.current;
          if (!controls) {
            respond({ status: "review_changed" });
            return;
          }
          const result = controls.control(call.arguments);
          send({ type: "DIRECT" });
          void afterCommit().then(() => {
            send({ type: "DONE" });
            respond(result);
          });
          return;
        }
        if (call.name === "review_transcript") {
          if (!editor.reviewTranscript?.(call.arguments)) {
            respond({ error: true });
            return;
          }
          send({ type: "DIRECT" });
          void afterCommit().then(() => {
            send({ type: "DONE" });
            respond({ status: "pending_review" });
          });
          return;
        }
        if (call.name === "correct_transcript") {
          const direct = current.context.mode !== "review";
          const finish = (value: object) => {
            void afterCommit().then(() => {
              send({ type: "DONE" });
              respond(value);
            });
          };
          if (
            !editor.correctTranscript?.(
              call.arguments,
              direct,
              direct
                ? (status, count) => {
                    finish(
                      status === "applied" || status === "unchanged"
                        ? { status, count }
                        : { error: true },
                    );
                  }
                : undefined,
            )
          ) {
            respond({ error: true });
            return;
          }
          send({ type: "DIRECT" });
          if (!direct) {
            finish({ status: "pending_review" });
          }
          return;
        }
        if (call.name === "review_cuts") {
          const { clipId, includeEdges } = call.arguments;
          const { prepared } = call;
          const targets = pauseTargets(
            compile(project).clips,
            clipId ?? selected,
            clipId ? [] : editor.batch,
          );
          if (
            !editor.reviewCuts ||
            !targets.length ||
            (prepared && !samePauseTargets(prepared.cuts, targets))
          ) {
            respond({ error: true });
            return;
          }
          const applyBatch = prepared?.choice === "apply";
          if (applyBatch) {
            if (!edit(cutProject(project, prepared.cuts.ranges))) {
              respond({ error: true });
              return;
            }
          } else {
            editor.reviewCuts({ kind: "mcp", clipId, includeEdges, prepared: prepared?.cuts });
          }
          send({ type: "DIRECT" });
          void afterCommit().then(() => {
            send({ type: "DONE" });
            respond({ status: applyBatch ? "applied" : "pending_review" });
          });
          return;
        }
        if (call.name === "open_project" || call.name === "create_project") {
          if (unsaved) {
            respond({ error: "unsaved" });
            return;
          }
          const action = call.name === "open_project" ? "open" : "create";
          send({ type: "DIRECT" });
          void switchByPath(call.arguments.path, action, request)
            .then(
              (id) =>
                window.desktop.invoke("editorResult", {
                  id,
                  request,
                  value: { status: "opened" },
                }),
              () => respond({ error: action }),
            )
            .catch(() => {})
            .finally(() => {
              send({ type: "DONE" });
            });
          return;
        }
        const result = prepareMcpReview(project, preferredResolution, { call, revision, request });
        if ("reply" in result) {
          respond(result.reply);
          return;
        }
        const { item, skipped } = result;
        const { warning } = item;
        if (
          current.context.mode !== "review" &&
          !warning &&
          call.name !== "propose_sequence" &&
          call.name !== "propose_clip_edit" &&
          call.name !== "propose_composition"
        ) {
          send({ type: "DIRECT" });
          void apply(item)
            .finally(() => {
              send({ type: "DONE" });
            })
            .then(
              (value) => respond(skipped ? { ...value, skipped } : value),
              () =>
                respond({
                  error:
                    call.name === "allow_domain"
                      ? "network"
                      : call.name === "export_video"
                        ? "export"
                        : true,
                }),
            );
          return;
        }
        send({ type: "REVIEW", item });
        respond({
          status: "pending_review",
          ...(skipped ? { skipped } : null),
          ...(warning ? { warning } : null),
        });
      } catch {
        respond({ error: true });
      }
    },
  });
  return { dismiss, apply };
}
