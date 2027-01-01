import { useState } from "react";
import type { ActorRefFrom } from "xstate";
import type { readCard } from "./card-fields";
import type { AssetChange, AssetOperation } from "./global-asset-operation";
import {
  addClip,
  cardAsset,
  cardStyle,
  libraryAssets,
  removeAssets,
  renameAsset,
  saveCard,
  uid,
} from "./model";
import type { Asset, CardAsset, Clip, LibraryAsset, Project } from "./model";
import type { projectOperation } from "./project-operation";
import { screens } from "./sample";
import { useGlobalAssets } from "./useGlobalAssets";

type Commands = Pick<
  AssetOperation,
  "project" | "revision" | "current" | "save" | "pendingSave" | "fail"
> & {
  id?: string;
  assetId?: string;
  operations: ActorRefFrom<typeof projectOperation>;
  reviewing: boolean;
  stop: () => void;
  close: () => void;
  command: (action: string, target?: string) => void;
  edit: (next: Project, fromImport?: boolean) => boolean;
  editTimeline: (next: Project) => boolean;
  select: (clipId: string) => void;
  openLibrary: () => void;
};

export function useAssetCommands({
  id,
  assetId,
  project,
  revision,
  current,
  operations,
  save,
  pendingSave,
  reviewing,
  stop,
  close,
  command,
  edit,
  editTimeline,
  select,
  openLibrary,
  fail,
}: Commands) {
  const [tab, changeTab] = useState("Media");
  const [revealCard, setRevealCard] = useState<string>();
  const global = tab === "Global";
  const { globals, mutate } = useGlobalAssets(id, global);
  const target = assetId
    ? (global ? globals.data : libraryAssets(project))?.find((asset) => asset.id === assetId)
    : undefined;

  function update(change: AssetChange) {
    if (!id || !operations.getSnapshot().matches("idle")) {
      return;
    }
    if (reviewing && change.action === "importGlobalAsset") {
      fail("Show the original or apply the proposed edit before editing.");
      return;
    }
    stop();
    fail("");
    close();
    operations.send({
      type: "UPDATE_ASSETS",
      input: {
        change,
        project,
        revision,
        current,
        mutate,
        edit: (next) => edit(next, true),
        pendingSave,
        save,
        changeTab,
        fail,
      },
    });
  }

  function place(asset: LibraryAsset, track: Clip["track"] = "voice", position?: number) {
    try {
      const clipId = uid();
      if (edit(addClip(project, asset, track, position, clipId))) {
        select(clipId);
      }
    } catch (error) {
      fail(error);
    }
  }

  function rename(asset: LibraryAsset, name: string) {
    if (global) {
      update({ action: "renameGlobalAsset", assetId: asset.id, name });
      return;
    }
    edit({
      ...project,
      assets: project.assets.map((a) => (a.id === asset.id ? renameAsset(a, name) : a)),
      cards: project.cards?.map((a) => (a.id === asset.id ? renameAsset(a, name) : a)),
    });
  }

  function move(asset: Asset) {
    update(
      global
        ? { action: "importGlobalAsset", assetId: asset.id, move: true }
        : { action: "promoteAsset", asset, move: true },
    );
  }

  function prepareRemoval(asset: LibraryAsset | "all") {
    const ids = new Set(asset === "all" ? libraryAssets(project).map((a) => a.id) : [asset.id]);
    const next = removeAssets(project, ids);
    return {
      count: ids.size,
      uses: project.clips.length - next.clips.length,
      confirm: () => edit(next),
    };
  }

  function storeCard(fields: ReturnType<typeof readCard>, existing?: CardAsset, placement?: Clip) {
    const card = cardAsset.safeParse({
      id: existing?.id ?? uid(),
      kind: "card",
      name: existing?.originalName ? existing.name : fields.card.replaceAll(/\s+/g, " "),
      originalName: existing?.originalName,
      ...fields,
    });
    if (!card.success) {
      fail(card.error);
      return;
    }
    if (editTimeline(saveCard(project, card.data, placement)) && (!placement || !existing)) {
      openLibrary();
      changeTab("Media");
      setRevealCard(card.data.id);
    }
  }

  function saveDefaults(fields: ReturnType<typeof readCard>["cardStyle"]) {
    const next = cardStyle.safeParse(fields);
    if (!next.success) {
      fail(next.error);
      return;
    }
    edit({ ...project, cardDefaults: next.data });
  }

  const thumb = (a: Asset) =>
    id ? "cut://" + id + "/" + a.id + ".jpg" : screens[Number(a.id.slice(1))];

  return {
    place,
    thumb,
    storeCard,
    resetLibrary() {
      changeTab("Media");
      setRevealCard(undefined);
    },
    showNotes() {
      openLibrary();
      changeTab("Notes");
    },
    showTranscript() {
      openLibrary();
      changeTab("Transcript");
    },
    library: {
      tab,
      changeTab,
      globals: id
        ? { items: globals.data, status: globals.status, retry: () => void globals.refetch() }
        : undefined,
      reveal: revealCard ? { id: revealCard, done: () => setRevealCard(undefined) } : undefined,
      thumb: global ? (a: Asset) => "cut://" + id + "/global/" + a.id + ".jpg" : thumb,
      add: global
        ? (a: LibraryAsset) => update({ action: "importGlobalAsset", assetId: a.id })
        : place,
      promote: id ? (asset: Asset) => update({ action: "promoteAsset", asset }) : undefined,
      move: id ? (a: Asset) => command("moveAsset", a.id) : undefined,
      editCard: (id: string) => command("editCard", id),
      rename: (a: LibraryAsset) => command("renameAsset", a.id),
      remove: (a: LibraryAsset) => command("removeAsset", a.id),
    },
    dialogs: {
      id,
      project,
      target,
      global,
      cancel: close,
      rename,
      move,
      prepareRemoval,
      storeCard,
      saveDefaults,
      removeGlobal: (asset: Asset) => update({ action: "deleteGlobalAsset", assetId: asset.id }),
    },
  };
}
