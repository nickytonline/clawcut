import { CardFields } from "./CardFields";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { linkedPair, updateClip, projectSchema, matchingCard, fps, reorder } from "./model";
import type { Project } from "./model";
import { Button } from "./ui";
import { cardUsage, readCard } from "./card-fields";
import { displayError } from "./useEditorWorkspace";
import type { Workspace } from "./useEditorWorkspace";
import type { DialogProps } from "./EditorFeedback";

export function ClipDialog({
  id,
  p,
  picked,
  modal,
  assets,
  command,
  edit,
  editTimeline,
  fail,
  dialog,
}: DialogProps) {
  if (modal !== "clip" || !picked) {
    return null;
  }
  const pair = linkedPair(p, picked.id);
  const source = p.assets.find((a) => a.id === picked.asset);
  const linkedCard = picked.card ? p.cards?.find((card) => card.id === picked.asset) : undefined;
  const match = matchingCard(p, picked);
  const { placements, saveCardLabel } = cardUsage(p, linkedCard ?? match);

  return dialog(
    source?.name ?? "Edit card",
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const fields = picked.card ? readCard(data) : null;
        const clip = readClip(picked, data, !!pair, fields);
        if (!clip.success) {
          fail(displayError(clip.error));
          return;
        }
        const saveNew = e.nativeEvent.submitter?.getAttribute("value") === "new";
        const existing = linkedCard ?? (data.has("linkCard") ? match : undefined);
        if (fields && (saveNew || existing)) {
          assets.storeCard(fields, saveNew ? undefined : existing, clip.data);
        } else {
          editTimeline(updateClip(p, clip.data));
        }
      }}
    >
      {picked.card && (
        <TimelineCardFields
          id={id}
          p={p}
          picked={picked}
          linkedCard={linkedCard}
          match={match}
          placements={placements}
        />
      )}
      {!picked.card && <ClipTiming picked={picked} source={source} />}
      <TrackFields p={p} picked={picked} edit={edit} />
      <ClipActions
        picked={picked}
        pair={!!pair}
        allowReplacement={!!source && !pair}
        command={command}
        label={linkedCard ? saveCardLabel : "Apply"}
      />
    </form>,
  );
}

type SelectedClip = NonNullable<Workspace["picked"]>;

function readClip(
  picked: SelectedClip,
  data: FormData,
  pair: boolean,
  fields: ReturnType<typeof readCard> | null,
) {
  return projectSchema.shape.clips.element.safeParse({
    ...picked,
    frames: Number(data.get("frames")),
    offset: Number(data.get("offset")),
    start: Number(data.get("start")),
    layout: data.get("layout") ?? "fit",
    muted: pair && !picked.linkedTo ? true : data.has("muted"),
    fade: data.has("fade"),
    openingHold: Number(data.get("openingHold")) || undefined,
    ...fields,
    track: picked.track === "video" || picked.linkedTo ? picked.track : data.get("track"),
  });
}

function TimelineCardFields({
  id,
  p,
  picked,
  linkedCard,
  match,
  placements,
}: Pick<Workspace, "id" | "p"> & {
  picked: SelectedClip;
  linkedCard: ReturnType<typeof matchingCard>;
  match: ReturnType<typeof matchingCard>;
  placements: number;
}) {
  return (
    <>
      <>
        {linkedCard ? (
          <p className="mb-3 max-w-xl wrap-anywhere text-(--secondary)">
            Saving updates “{linkedCard.name}” in Assets and{" "}
            {placements > 1 ? "all " + placements + " timeline cards" : "this timeline card"}.
            {placements > 1 && " Save as new card to change only this one."}
          </p>
        ) : match ? (
          <label className="max-w-xl wrap-anywhere">
            <input type="checkbox" name="linkCard" /> Link to and update “{match.name}” in Assets
            {placements > 0 &&
              " and its " + placements + " linked " + (placements === 1 ? "card" : "cards")}
          </label>
        ) : (
          <p className="mb-3 text-(--secondary)">This timeline card is independent of Assets.</p>
        )}
        <CardFields session={id} initial={picked} portrait={p.portrait} />
      </>
    </>
  );
}

function TrackFields({
  p,
  picked,
  edit,
}: Pick<Workspace, "p" | "edit"> & { picked: SelectedClip }) {
  const videoClips = p.clips.filter((c) => c.track === "video");
  const order = videoClips.indexOf(picked);

  return (
    <>
      {picked.track === "video" ? (
        <>
          <label>
            Layout
            <select name="layout" defaultValue={picked.layout}>
              <option value="fit">Fit</option>
              <option value="fill">Fill and crop</option>
              <option value="inset">Inset</option>
            </select>
          </label>
          {!picked.card && (
            <label>
              <input name="fade" type="checkbox" defaultChecked={picked.fade === true} /> Fade in
              and out
            </label>
          )}
          <div className="row">
            <Button
              label="Move earlier"
              disabled={order <= 0}
              onClick={() => edit(reorder(p, picked.id, order - 1))}
            >
              <ArrowLeft /> Earlier
            </Button>
            <Button
              label="Move later"
              disabled={order >= videoClips.length - 1}
              onClick={() => edit(reorder(p, picked.id, order + 1))}
            >
              Later <ArrowRight />
            </Button>
          </div>
        </>
      ) : picked.linkedTo ? null : (
        <>
          <label>
            Track
            <select name="track" defaultValue={picked.track}>
              <option value="clipAudio">Clip audio</option>
              <option value="voice">Voice</option>
              <option value="music">Music</option>
            </select>
          </label>
          <label>
            Start frame
            <input name="start" type="number" min="0" defaultValue={picked.start} />
          </label>
        </>
      )}
    </>
  );
}

function ClipTiming({
  picked,
  source,
}: {
  picked: SelectedClip;
  source?: Project["assets"][number];
}) {
  return (
    <>
      {source && source.kind !== "image" && (
        <label>
          Source in-point (frames)
          <input name="offset" min="0" type="number" defaultValue={picked.offset} />
        </label>
      )}
      <label>
        Duration (frames at 30 fps)
        <input name="frames" required type="number" min="1" defaultValue={picked.frames} />
      </label>
      {source?.kind === "video" && (
        <label>
          Opening hold (frames)
          <input
            name="openingHold"
            type="number"
            min="0"
            max={fps}
            defaultValue={picked.openingHold ?? 0}
          />
          <small>
            Show this frame from the start. Zero restores the original. Sound stays in sync.
          </small>
        </label>
      )}
    </>
  );
}

function ClipActions({
  picked,
  pair,
  allowReplacement,
  command,
  label,
}: {
  picked: SelectedClip;
  pair: boolean;
  allowReplacement: boolean;
  command: Workspace["command"];
  label: string;
}) {
  return (
    <>
      {pair && (
        <p>
          Audio and video move and trim together.{" "}
          <button type="button" className="soft" onClick={() => command("unlink")}>
            Unlink
          </button>
        </p>
      )}
      {!picked.card && (!pair || picked.linkedTo) && (
        <label>
          <input name="muted" type="checkbox" defaultChecked={picked.muted} /> Mute audio
        </label>
      )}
      <div className="row">
        {allowReplacement && (
          <Button label="Replace take" onClick={() => command("replace")}>
            Replace take
          </Button>
        )}
        <button type="submit" className="primary">
          {label}
        </button>
        {picked.card && (
          <button type="submit" className="soft" value="new">
            Save as new card
          </button>
        )}
      </div>
    </>
  );
}
