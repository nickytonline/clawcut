import { Menu } from "@base-ui/react/menu";
import { Paperclip, Music2, X } from "lucide-react";
import type { RefObject } from "react";
import type { Asset } from "./model";
import { Button } from "./ui";

function AssetLabel({ asset, id }: { asset: Asset; id: string }) {
  return (
    <>
      {asset.kind === "audio" ? (
        <Music2 />
      ) : (
        <img
          alt=""
          draggable={false}
          className="h-7 w-10 shrink-0 rounded object-contain bg-black/20"
          src={"cut://" + id + "/" + asset.id + ".jpg"}
        />
      )}
      <span className="min-w-0 grow truncate text-left" title={asset.name}>
        {asset.name}
      </span>
    </>
  );
}

export function AssetPicker({
  assets,
  id,
  attach,
  composer,
  disabled,
}: {
  assets: Array<Asset>;
  id: string;
  attach: (asset: Asset) => void;
  composer: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        className="context"
        aria-label="Add asset"
        title="Add asset"
        disabled={disabled}
      >
        <Paperclip />
        <span>Add asset</span>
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
            aria-label="Choose a project asset"
            finalFocus={composer}
          >
            <div className="prompt-heading">
              {assets.length ? "Media · newest first" : "Import media to add a reference"}
            </div>
            {assets.toReversed().map((asset) => (
              <Menu.Item key={asset.id} label={asset.name} onClick={() => attach(asset)}>
                <AssetLabel asset={asset} id={id} />
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function AssetReference({
  asset,
  id,
  remove,
  disabled,
}: {
  asset?: Asset;
  id: string;
  remove: () => void;
  disabled: boolean;
}) {
  return (
    <div
      className="mb-2 flex items-center gap-2 rounded-md border border-(--border) bg-(--control) p-1 text-xs"
      role="status"
    >
      {asset ? <AssetLabel asset={asset} id={id} /> : <span>Asset removed from Media</span>}
      <Button label="Remove asset reference" onClick={remove} disabled={disabled}>
        <X />
      </Button>
    </div>
  );
}
