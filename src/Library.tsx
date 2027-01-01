import { useMachine } from "@xstate/react";
import { assetPreview } from "./asset-preview";
import {
  Activity,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import {
  BookPlus,
  ArrowRightLeft,
  Copy,
  Check,
  Funnel,
  X,
  LayoutGrid,
  Search,
  Plus,
  Music2,
  Pause,
  Play,
  Pencil,
  Film,
  Image,
  Upload,
  Type,
  Trash2,
} from "lucide-react";
import { compile, time, noteFrame, friendlyName, libraryAssets } from "./model";
import type { Project, Note, Asset, LibraryAsset, Clip } from "./model";
import { CardFace } from "./CardFields";
import { Button, Divider, Wave } from "./ui";
import { isElement } from "./dom";

type MediaType = "all" | LibraryAsset["kind"];
const mediaTypes = [
  { value: "all", label: "All media", icon: LayoutGrid },
  { value: "video", label: "Video", icon: Film },
  { value: "audio", label: "Audio", icon: Music2 },
  { value: "image", label: "Images", icon: Image },
  { value: "card", label: "Title cards", icon: Type },
] as const;

function MediaFilter({
  cards,
  value,
  onChange,
}: {
  cards: boolean;
  value: MediaType;
  onChange: (type: MediaType) => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        className="soft media-filter"
        data-active={value !== "all"}
        aria-label="Filter by media type"
        title="Filter by media type"
      >
        <Funnel />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="z-30" align="end" sideOffset={6}>
          <Menu.Popup className="media-menu" aria-label="Media type">
            <Menu.RadioGroup value={value} onValueChange={onChange}>
              {(cards ? mediaTypes : mediaTypes.slice(0, -1)).map(
                ({ value, label, icon: Icon }) => (
                  <Menu.RadioItem key={value} value={value} closeOnClick>
                    <Icon />
                    {label}
                    <Menu.RadioItemIndicator className="ml-auto">
                      <Check />
                    </Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ),
              )}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export type NoteSelection = { id: string; editing: boolean };
const statuses: Array<Note["status"]> = ["open", "addressed", "accepted"];

function NoteCard({
  note,
  frame,
  selection,
  open,
  finish,
  update,
  remove,
}: {
  note: Note;
  frame: number;
  selection?: NoteSelection;
  open: () => void;
  finish: () => void;
  update: (note: Note, modified: boolean) => boolean;
  remove: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  const [draft, setDraft] = useState<Partial<Pick<Note, "text" | "status">>>({});
  const editing = selection?.editing;
  const text = draft.text ?? note.text;
  const status = draft.status ?? note.status;
  const dirty = text !== note.text || status !== note.status;
  const timestamp =
    time(frame) + (note.clip ? " · Clip" : note.end !== undefined ? " – " + time(note.end) : "");

  useEffect(() => {
    if (!selection) {
      return;
    }
    card.current?.scrollIntoView?.({ block: "nearest" });
    card.current
      ?.querySelector<HTMLElement>(selection.editing ? "textarea" : ".note-summary")
      ?.focus({ preventScroll: true });
  }, [selection]);

  function close() {
    setDraft({});
    finish();
  }

  return (
    <article ref={card} className="note-card" aria-current={selection ? "true" : undefined}>
      <button type="button" className="note-summary" onClick={open} title="Edit note">
        <span className="note-time flex items-center justify-between gap-2">
          {timestamp}
          {!editing && <Pencil aria-hidden="true" />}
        </span>
        {!editing && <span className="note-text">{text}</span>}
        {!editing && dirty && <small>Unsaved draft</small>}
      </button>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!editing || !text.trim()) {
            return;
          }
          const textChanged = text.trim() !== note.text;
          if (textChanged || status !== note.status) {
            if (!update({ ...note, text: text.trim(), status }, textChanged)) {
              return;
            }
          }
          close();
        }}
        onKeyDown={(e) => {
          if (!editing || e.nativeEvent.isComposing) {
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            e.currentTarget.requestSubmit();
          }
        }}
      >
        {editing && (
          <textarea
            aria-label="Note text"
            rows={3}
            required
            maxLength={1500}
            value={text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          />
        )}
        <div className="row">
          <select
            aria-label="Note status"
            value={status}
            onChange={(e) => {
              const next = statuses.find((s) => s === e.target.value);
              if (!next) {
                return;
              }
              if (editing || dirty) {
                setDraft({ ...draft, status: next });
              } else {
                update({ ...note, status: next }, false);
              }
            }}
          >
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <Button label="Remove note" onClick={remove}>
            <Trash2 />
          </Button>
        </div>
        {editing && (
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="soft" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={!text.trim()}>
              Save note
            </button>
          </div>
        )}
      </form>
    </article>
  );
}

export function RenameAssetForm({
  asset,
  save,
  cancel,
}: {
  asset: LibraryAsset;
  save: (name: string) => void;
  cancel: () => void;
}) {
  const [draft, setDraft] = useState(() => asset.name);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.select();
  }, []);
  const name = friendlyName.safeParse(draft);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (name.success && name.data !== asset.name) {
          save(name.data);
        }
      }}
    >
      <label>
        Asset name
        <input
          ref={input}
          required
          maxLength={255}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <p className="mt-2 wrap-anywhere text-(--dim)">
        {asset.kind === "card"
          ? "Card text · " + asset.card
          : "Original file · " + (asset.originalName ?? asset.name)}
      </p>
      <div className="mt-5 flex justify-end gap-3">
        <button type="button" className="soft" onClick={cancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="primary"
          disabled={!name.success || name.data === asset.name}
        >
          Rename
        </button>
      </div>
    </form>
  );
}

export function Library({
  transcript,
  side = "left",
  sidebarTrigger,
  p,
  tab,
  changeTab,
  activeNote,
  openNote,
  finishNote,
  noteModified,
  command,
  reveal,
  editCard,
  thumb,
  audioPreview,
  globals,
  promote,
  move,
  add,
  remove,
  rename,
  edit,
  seek,
  left,
  resize,
  maxWidth = 370,
}: {
  side?: "left" | "right";
  transcript?: ReactNode;
  sidebarTrigger?: ReactNode;
  p: Project;
  tab: string;
  changeTab: (tab: string) => void;
  activeNote?: NoteSelection;
  openNote: (id: string) => void;
  finishNote: (id: string) => void;
  noteModified: () => void;
  command: (action: string) => void;
  reveal?: { id: string; done: () => void };
  editCard?: (id: string) => void;
  thumb: (a: Asset) => string;
  audioPreview?: { session: string; playing: boolean; pauseTimeline: () => void };
  globals?: {
    items?: Array<Asset>;
    status: "pending" | "error" | "success";
    retry: () => void;
  };
  promote?: (a: Asset) => void;
  move?: (a: Asset) => void;
  add: (a: LibraryAsset, t?: Clip["track"]) => void;
  remove: (a: LibraryAsset) => void;
  rename: (a: LibraryAsset) => void;
  edit: (p: Project) => boolean;
  seek: (frame: number) => void;
  left: number;
  maxWidth?: number;
  resize: (width: number) => void;
}) {
  const plan = useMemo(() => (p.notes.length ? compile(p) : undefined), [p]);
  const openNotes = p.notes.filter((n) => n.status === "open").length;
  const updateNote = (next: Note, modified: boolean) => {
    const updated = edit({
      ...p,
      notes: p.notes.map((n) =>
        n.id === next.id ? { ...next, status: modified ? "open" : next.status } : n,
      ),
    });
    if (updated && modified) {
      noteModified();
    }
    return updated;
  };
  return (
    <Tabs.Root
      render={<aside />}
      className="pane library"
      aria-label="Project"
      value={tab}
      onValueChange={(value) => {
        if (typeof value === "string") {
          changeTab(value);
        }
      }}
    >
      <div className="tabs">
        <Tabs.List className="project-tabs" aria-label="Project views" activateOnFocus>
          <Tabs.Tab value="Media">
            <span>Assets</span>
          </Tabs.Tab>
          <Tabs.Tab value="Global">
            <span>Global assets</span>
          </Tabs.Tab>
          <Tabs.Tab
            value="Notes"
            aria-label={
              openNotes > 0
                ? `Notes, ${openNotes} open ${openNotes === 1 ? "note" : "notes"}`
                : "Notes"
            }
          >
            <span>Notes</span>
            {openNotes > 0 && <b aria-hidden="true">{openNotes}</b>}
          </Tabs.Tab>
          {transcript && (
            <Tabs.Tab value="Transcript" className="script-tab" title="Edit by transcript">
              <span>Transcript</span>
            </Tabs.Tab>
          )}
        </Tabs.List>
        {sidebarTrigger}
      </div>
      {["Media", "Global"].map((view) => (
        <Tabs.Panel key={view} value={view} className="project-view" tabIndex={-1}>
          <LibraryAssets
            global={view === "Global"}
            globals={globals}
            project={p}
            reveal={reveal}
            editCard={editCard}
            command={command}
            thumb={thumb}
            audioPreview={audioPreview}
            add={add}
            remove={remove}
            rename={rename}
            promote={promote}
            move={move}
          />
        </Tabs.Panel>
      ))}
      {transcript && (
        <Tabs.Panel value="Transcript" className="project-view" tabIndex={-1}>
          {transcript}
        </Tabs.Panel>
      )}
      <Tabs.Panel value="Notes" className="project-view" keepMounted tabIndex={-1}>
        <Activity mode={tab === "Notes" ? "visible" : "hidden"}>
          <div className="grow overflow-auto p-3">
            <div className="row mb-3">
              <h3>Review notes</h3>
              <button type="button" className="soft" onClick={() => command("note")}>
                <Plus />
                Add note
              </button>
            </div>
            {p.notes.map((n) => (
              <NoteCard
                key={n.id}
                note={n}
                frame={noteFrame(p, n, plan)}
                selection={activeNote?.id === n.id ? activeNote : undefined}
                open={() => openNote(n.id)}
                finish={() => finishNote(n.id)}
                update={(next, modified) => updateNote(next, modified)}
                remove={() => edit({ ...p, notes: p.notes.filter((m) => m !== n) })}
              />
            ))}
            <h3>Beats &amp; phrases</h3>
            {p.markers.map((m) => (
              <div className="row my-2" key={m.id}>
                <button type="button" onClick={() => seek(m.at)}>
                  {time(m.at)} {m.text}
                </button>
                <Button
                  label="Remove marker"
                  onClick={() => edit({ ...p, markers: p.markers.filter((b) => b !== m) })}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          </div>
        </Activity>
      </Tabs.Panel>
      <Divider
        axis={side}
        label="Project panel width"
        value={left}
        min={222}
        max={maxWidth}
        change={resize}
      />
    </Tabs.Root>
  );
}

function LibraryAssets({
  global,
  globals,
  project,
  reveal,
  ...actions
}: Omit<ComponentProps<typeof AssetGrid>, "items"> & {
  globals: ComponentProps<typeof Library>["globals"];
  project: Project;
}) {
  if (!global) {
    return (
      <AssetGrid
        key="project"
        global={false}
        items={libraryAssets(project)}
        reveal={reveal}
        {...actions}
      />
    );
  }
  if (!globals) {
    return <p className="p-3">Open a project in the desktop app to use Global assets.</p>;
  }
  if (globals.status === "error") {
    return (
      <div className="p-3">
        <p role="alert">Couldn’t load global assets.</p>
        <button type="button" className="soft mt-2" onClick={globals.retry}>
          Retry
        </button>
      </div>
    );
  }
  if (globals.status === "pending") {
    return (
      <p role="status" className="p-3">
        Loading global assets…
      </p>
    );
  }
  return <AssetGrid key="global" global items={globals.items ?? []} {...actions} />;
}

function AssetAudio({
  src,
  paused,
  proxy,
  end,
  fail,
}: {
  src: string;
  paused: boolean;
  proxy: boolean;
  end: () => void;
  fail: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const url = proxy ? src.replace("/media/", "/proxy/") : src;
  const reportFailure = useEffectEvent(fail);
  useLayoutEffect(() => {
    const player = audio.current;
    if (!player || paused) {
      return;
    }
    let active = true;
    function failed() {
      if (active) {
        active = false;
        reportFailure();
      }
    }
    player.addEventListener("error", failed);
    void player.play().catch(failed);
    return () => {
      active = false;
      player.removeEventListener("error", failed);
      player.pause();
    };
  }, [url, paused]);
  return <audio key={url} ref={audio} src={url} onEnded={end} />;
}

function matchingAssets(items: Array<LibraryAsset>, type: MediaType, query: string) {
  return items.filter(
    (a) =>
      (type === "all" || a.kind === type) &&
      (a.name.toLowerCase().includes(query) ||
        a.originalName?.toLowerCase().includes(query) ||
        (a.kind === "card" &&
          (a.card.toLowerCase().includes(query) || a.subtitle?.toLowerCase().includes(query)))),
  );
}

function useAssetFilter(
  items: Array<LibraryAsset>,
  reveal: ComponentProps<typeof Library>["reveal"],
) {
  const [selected, select] = useState<string>();
  const [search, setSearch] = useState("");
  const [type, setType] = useState<MediaType>("all");
  const toReveal = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!reveal) {
      return;
    }
    toReveal.current?.querySelector("button")?.focus({ preventScroll: true });
    toReveal.current?.scrollIntoView?.({ block: "nearest" });
    reveal.done();
  }, [reveal]);
  const typeLabel = mediaTypes.find((item) => item.value === type)?.label;
  const query = search.trim().toLowerCase();
  const assets = matchingAssets(items, type, query);
  if (reveal) {
    if (selected !== reveal.id) {
      select(reveal.id);
    }
    if ((query || type !== "all") && !assets.some((a) => a.id === reveal.id)) {
      setSearch("");
      setType("all");
    }
  }
  const current = assets.find((a) => a.id === selected);
  return { search, setSearch, type, setType, typeLabel, assets, current, select, toReveal };
}

function useAssetPlayback(
  assets: Array<LibraryAsset>,
  audioPreview: ComponentProps<typeof Library>["audioPreview"],
  global: boolean,
) {
  const [preview, send] = useMachine(assetPreview);
  const source = assets.find((a) => a.id === preview.context.id);
  const stopPreview = !!preview.context.id && (!source || !audioPreview || audioPreview.playing);
  useLayoutEffect(() => {
    if (stopPreview) {
      send({ type: "STOP" });
    }
  }, [stopPreview, send]);
  const playingId = preview.hasTag("playing") ? preview.context.id : undefined;
  const proxy = preview.matches("proxy");
  function toggleAudio(id: string) {
    audioPreview?.pauseTimeline();
    if (preview.context.id !== id || preview.matches("failed")) {
      send({ type: "PLAY", id });
    } else {
      send({ type: playingId ? "PAUSE" : "RESUME" });
    }
  }
  if (source?.kind !== "audio" || !audioPreview || stopPreview) {
    return { playingId, toggleAudio, player: null };
  }
  const player = preview.matches("failed") ? (
    <p role="alert" className="mb-2 wrap-anywhere">
      Couldn’t play {source.name}.
    </p>
  ) : (
    <AssetAudio
      key={source.id}
      src={
        "cut://" + audioPreview.session + "/" + (global ? "global/media/" + source.id : source.path)
      }
      paused={!playingId}
      proxy={proxy}
      end={() => send({ type: "STOP" })}
      fail={() => send({ type: proxy ? "PROXY_ERROR" : "SOURCE_ERROR" })}
    />
  );
  return { playingId, toggleAudio, player };
}

function AssetGrid({
  items,
  global,
  command,
  reveal,
  editCard,
  thumb,
  audioPreview,
  add,
  remove,
  rename,
  promote,
  move,
}: Pick<
  ComponentProps<typeof Library>,
  | "command"
  | "reveal"
  | "editCard"
  | "thumb"
  | "audioPreview"
  | "add"
  | "remove"
  | "rename"
  | "promote"
  | "move"
> & {
  global: boolean;
  items: Array<LibraryAsset>;
}) {
  const { search, setSearch, type, setType, typeLabel, assets, current, select, toReveal } =
    useAssetFilter(items, reveal);
  const { playingId, toggleAudio, player } = useAssetPlayback(assets, audioPreview, global);
  return (
    <>
      <div className="row p-3 gap-2">
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label="Search media"
            value={search}
            placeholder="Search"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <MediaFilter
          cards={type === "card" || items.some((a) => a.kind === "card")}
          value={type}
          onChange={setType}
        />
        {!global && (
          <Button className="soft" label="Add media" onClick={() => command("import")}>
            <Plus />
            Add
          </Button>
        )}
      </div>
      {type !== "all" && (
        <div className="row px-3 pb-3 text-[12px] text-(--dim)">
          <Button
            className="filter-chip"
            label={`Clear ${typeLabel} filter`}
            onClick={() => setType("all")}
          >
            {typeLabel}
            <X />
          </Button>
          <span role="status">
            {assets.length} of {items.length}
          </span>
        </div>
      )}
      <div className="grow overflow-auto px-3">
        {player}
        <ContextMenu.Root
          onOpenChange={(open, details) => {
            if (!open) {
              return;
            }
            const target = details.event.target;
            const id =
              isElement(target) && target.closest<HTMLElement>("[data-asset-id]")?.dataset.assetId;
            if (id) {
              select(id);
            } else {
              details.cancel();
            }
          }}
        >
          <ContextMenu.Trigger className="assets">
            {assets.map((a) => (
              <div
                className="asset relative"
                key={a.id}
                ref={reveal?.id === a.id ? toReveal : undefined}
                data-asset-id={a.id}
                onKeyDown={(event) => {
                  if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
                    event.preventDefault();
                    const rect = event.currentTarget.getBoundingClientRect();
                    event.currentTarget.dispatchEvent(
                      new MouseEvent("contextmenu", {
                        bubbles: true,
                        cancelable: true,
                        button: 2,
                        clientX: rect.left + rect.width / 2,
                        clientY: rect.top + rect.height / 2,
                      }),
                    );
                  }
                  if (event.key === "F2") {
                    event.preventDefault();
                    rename(a);
                  }
                  if (event.key === "Delete" || event.key === "Backspace") {
                    event.preventDefault();
                    remove(a);
                  }
                }}
              >
                <button
                  type="button"
                  className={"thumbnail " + (a.kind === "audio" ? "audio" : "")}
                  draggable={!global}
                  onDragStart={
                    global
                      ? (e) => e.preventDefault()
                      : (e) => e.dataTransfer.setData("asset", a.id)
                  }
                  title={
                    a.name +
                    (global
                      ? " · Right-click for actions"
                      : " · Drag to timeline or right-click for actions")
                  }
                  aria-label={"Select " + a.name}
                  aria-pressed={current?.id === a.id}
                  aria-haspopup="menu"
                  aria-keyshortcuts="Shift+F10 F2"
                  onClick={() => select(a.id)}
                >
                  {a.kind === "audio" ? (
                    <Wave peaks={a.peaks.filter((_, i) => i % 5 === 0)} />
                  ) : a.kind === "card" ? (
                    <CardFace text={a.card} subtitle={a.subtitle} style={a.cardStyle} />
                  ) : (
                    <img alt="" src={thumb(a)} />
                  )}
                  <span>{time(a.frames).slice(3, 8)}</span>
                </button>
                {a.kind === "audio" && audioPreview && (
                  <Button
                    className="preview-asset"
                    label={(playingId === a.id ? "Pause " : "Play ") + a.name}
                    onClick={() => toggleAudio(a.id)}
                  >
                    {playingId === a.id ? (
                      <Pause fill="currentColor" />
                    ) : (
                      <Play fill="currentColor" />
                    )}
                  </Button>
                )}
                {!global && a.kind !== "card" && move && (
                  <Button
                    className="promote-asset"
                    label={"Move " + a.name + " to Global assets"}
                    onClick={() => move(a)}
                  >
                    <BookPlus />
                  </Button>
                )}
                <Button
                  className="remove-asset"
                  label={
                    global
                      ? "Delete " + a.name + " from Global assets"
                      : "Delete " + a.name + " from project"
                  }
                  onClick={() => remove(a)}
                >
                  <Trash2 />
                </Button>
                <div className="filename">
                  {a.kind === "audio" ? (
                    <Music2 />
                  ) : a.kind === "video" ? (
                    <Film />
                  ) : a.kind === "card" ? (
                    <Type />
                  ) : (
                    <Image />
                  )}
                  <button
                    type="button"
                    className="asset-name"
                    aria-label={"Rename " + a.name}
                    title={"Rename " + a.name + " (F2)"}
                    onClick={() => rename(a)}
                  >
                    <span>{a.name}</span>
                    <Pencil />
                  </button>
                  {!global && a.kind === "audio" && (
                    <Button label={"Add " + a.name + " as music"} onClick={() => add(a, "music")}>
                      <Plus />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </ContextMenu.Trigger>
          {current && (
            <AssetMenu
              current={current}
              global={global}
              add={add}
              move={move}
              rename={rename}
              promote={promote}
              remove={remove}
              editCard={editCard}
            />
          )}
        </ContextMenu.Root>
        {items.length > 0 && !assets.length && (
          <div className="grid justify-items-center gap-2 py-6 text-(--dim)">
            <p role="status">No matching media</p>
            <button
              type="button"
              className="soft"
              onClick={() => {
                setSearch("");
                setType("all");
              }}
            >
              Show all media
            </button>
          </div>
        )}
        {!items.length && !global && (
          <button type="button" className="empty" onClick={() => command("import")}>
            <Upload />
            Add recordings, audio or images
          </button>
        )}
      </div>
      {current && (
        <div className="px-3 py-2">
          <button type="button" className="soft w-full asset-action" onClick={() => add(current)}>
            {global ? <Copy /> : <Plus />} {appendLabel(global, current)}
          </button>
        </div>
      )}
      <LibraryFooter global={global} empty={!items.length} command={command} />
    </>
  );
}

function LibraryFooter({
  global,
  empty,
  command,
}: {
  global: boolean;
  empty: boolean;
  command: (action: string) => void;
}) {
  return global ? (
    <p className="p-3 text-(--dim) text-[12px] border-t border-(--line)">
      {!empty
        ? "Select an asset to copy it, or right-click for more actions."
        : "Promote an item from Assets to reuse it in any project on this device."}
    </p>
  ) : (
    <div className="library-foot">
      <button type="button" onClick={() => command("card")}>
        <Type />
        Add card
      </button>
      <Button
        className="col-span-2"
        label="Delete all assets"
        disabled={empty}
        onClick={() => command("removeAllAssets")}
      >
        <Trash2 />
        Delete all assets
      </Button>
    </div>
  );
}

function appendLabel(global: boolean, current: LibraryAsset) {
  return global
    ? "Copy to project"
    : current.kind === "audio"
      ? "Append to Voice"
      : "Append to timeline";
}

function AssetMenu({
  current,
  global,
  add,
  move,
  rename,
  promote,
  remove,
  editCard,
}: Pick<
  ComponentProps<typeof AssetGrid>,
  "global" | "add" | "move" | "rename" | "promote" | "remove" | "editCard"
> & { current: LibraryAsset }) {
  const moveItem = current.kind !== "card" && move && (
    <ContextMenu.Item onClick={() => move(current)}>
      <ArrowRightLeft /> {global ? "Move to project…" : "Move to Global assets…"}
    </ContextMenu.Item>
  );
  return (
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="timeline-menu-position" collisionPadding={8}>
        <ContextMenu.Popup className="timeline-menu" aria-label="Asset actions">
          {global && moveItem}
          <ContextMenu.Item onClick={() => add(current)}>
            {global ? <Copy /> : <Plus />} {appendLabel(global, current)}
          </ContextMenu.Item>
          {!global && current.kind === "audio" && (
            <ContextMenu.Item onClick={() => add(current, "music")}>
              <Music2 /> Append to Music
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator />
          {current.kind === "card" && editCard && (
            <ContextMenu.Item onClick={() => editCard(current.id)}>
              <Type /> Edit card…
            </ContextMenu.Item>
          )}
          <ContextMenu.Item onClick={() => rename(current)}>
            <Pencil /> Rename <kbd aria-hidden="true">F2</kbd>
          </ContextMenu.Item>
          {!global && moveItem}
          {!global && current.kind !== "card" && promote && (
            <ContextMenu.Item onClick={() => promote(current)}>
              <BookPlus /> Copy to Global assets
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator />
          <ContextMenu.Item onClick={() => remove(current)}>
            <Trash2 /> {global ? "Delete global asset…" : "Delete asset…"}
          </ContextMenu.Item>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  );
}
