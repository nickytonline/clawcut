import type { ReactNode } from "react";
import { CardFields, readCard, styleFields } from "./CardFields";
import { RenameAssetForm } from "./Library";
import type { CardAsset, LibraryAsset, Project } from "./model";
import type { useAssetCommands } from "./useAssetCommands";

export function cardUsage(project: Project, card?: CardAsset) {
  const placements = card ? project.clips.filter((c) => c.asset === card.id).length : 0;
  return { placements, saveCardLabel: placements > 1 ? "Update all " + placements : "Save card" };
}

function Confirm({
  cancel,
  onConfirm,
  label,
}: {
  cancel: () => void;
  onConfirm: () => void;
  label: string;
}) {
  return (
    <div className="mt-5 flex justify-end gap-3">
      <button type="button" className="soft" onClick={cancel}>
        Cancel
      </button>
      <button type="button" className="primary" onClick={onConfirm}>
        {label}
      </button>
    </div>
  );
}

type Props = ReturnType<typeof useAssetCommands>["dialogs"] & {
  modal: string;
  dialog: (title: string, content: ReactNode) => ReactNode;
};

export function AssetDialogs({
  modal,
  dialog,
  project: p,
  id,
  target,
  global,
  cancel,
  rename,
  move,
  prepareRemoval,
  removeGlobal,
  storeCard,
  saveDefaults,
}: Props) {
  function removalDialog(target: LibraryAsset | "all") {
    const all = target === "all";
    const { count, uses, confirm } = prepareRemoval(target);
    const clips = `${uses} timeline ${uses === 1 ? "clip" : "clips"}`;
    return dialog(
      all ? "Delete all assets?" : "Delete asset?",
      <>
        {all ? (
          <p>
            This will remove {count} {count === 1 ? "asset" : "assets"} and {clips} from this
            project, including media hidden by filters.
          </p>
        ) : (
          <>
            <p className="wrap-anywhere">
              <strong>{target.name}</strong>{" "}
              {target.kind === "card"
                ? "will be deleted from Assets. Timeline copies will stay in place."
                : uses === 0
                  ? "will be deleted from this project. It isn’t on the timeline."
                  : `will be deleted from this project along with ${clips}.`}
            </p>
            {uses > 0 && target.kind !== "audio" && (
              <p className="mt-2">Video gaps will close. Voice and music will stay in place.</p>
            )}
          </>
        )}
        <p className="mt-2">Files on disk will stay intact. You can undo this change.</p>
        <Confirm
          cancel={cancel}
          onConfirm={confirm}
          label={all ? "Delete all assets" : "Delete asset"}
        />
      </>,
    );
  }

  if (modal === "removeAllAssets") {
    return removalDialog("all");
  }
  if (modal === "removeAsset" && target) {
    if (!global) {
      return removalDialog(target);
    }
    if (target.kind !== "card") {
      return dialog(
        "Delete global asset?",
        <>
          <p className="wrap-anywhere">
            Permanently delete <strong>{target.name}</strong> from Global assets on this device?
            Copies in projects will stay intact.
          </p>
          <Confirm
            cancel={cancel}
            onConfirm={() => removeGlobal(target)}
            label="Delete global asset"
          />
        </>,
      );
    }
  }
  if (modal === "renameAsset" && target) {
    return dialog(
      global ? "Rename global asset" : "Rename asset",
      <RenameAssetForm asset={target} cancel={cancel} save={(name) => rename(target, name)} />,
    );
  }
  if (modal === "moveAsset" && target && target.kind !== "card") {
    const inUse = p.clips.some((clip) => clip.asset === target.id);
    return dialog(
      global ? "Move to project?" : "Move to Global assets?",
      <>
        <p className="wrap-anywhere">
          <strong>{target.name}</strong>
        </p>
        <p className="mt-2">
          {global
            ? "Clawcut will save this project, including any unsaved edits, before deleting the global copy. Undo won’t restore the global copy."
            : inUse
              ? "This asset will move from Assets to Global assets. Existing clips will keep playing from the media saved in this project."
              : "This asset will move from Assets to Global assets, where you can use it in any project on this device."}
        </p>
        <Confirm
          cancel={cancel}
          onConfirm={() => move(target)}
          label={global ? "Save and move" : "Move to Global assets"}
        />
      </>,
    );
  }
  if (modal === "cardDefaults") {
    return dialog(
      "Title card defaults",
      <form
        onSubmit={(event) => {
          event.preventDefault();
          saveDefaults(styleFields(new FormData(event.currentTarget)));
        }}
      >
        <CardFields session={id} portrait={p.portrait} defaults={p.cardDefaults} defaultsOnly />
        <div className="flex items-center justify-between gap-3">
          <p className="text-(--dim)">Applies to new cards in this project.</p>
          <button type="submit" className="primary">
            Apply defaults
          </button>
        </div>
      </form>,
    );
  }
  const editingCard = modal === "editCard" && target?.kind === "card" ? target : undefined;
  if (modal === "card" || editingCard) {
    const { placements, saveCardLabel } = cardUsage(p, editingCard);
    return dialog(
      editingCard ? "Edit card" : "Add card",
      <form
        onSubmit={(event) => {
          event.preventDefault();
          storeCard(readCard(new FormData(event.currentTarget)), editingCard);
        }}
      >
        {editingCard && placements > 0 && (
          <p className="mb-3 text-(--secondary)">
            Saving updates{" "}
            {placements === 1
              ? "one linked timeline card"
              : "all " + placements + " linked timeline cards"}
            .
          </p>
        )}
        <CardFields
          defaults={p.cardDefaults}
          session={id}
          initial={editingCard}
          portrait={p.portrait}
        />
        <div className="flex justify-end gap-3">
          <button type="button" className="soft" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            {editingCard ? saveCardLabel : "Add to Assets"}
          </button>
        </div>
      </form>,
    );
  }
  return null;
}
