import { useState } from "react";
import {
  LayoutGrid,
  MessageSquareText,
  Search,
  Plus,
  Music2,
  Film,
  Image,
  Upload,
  Type,
  FileText,
  Trash2,
} from "lucide-react";
import { time, noteFrame, type Project, type Note, type Asset, type Clip } from "./model";
import { Button, Divider, Wave } from "./ui";

export function Library({
  p,
  tab,
  changeTab,
  command,
  thumb,
  add,
  edit,
  seek,
  left,
  resize,
}: {
  p: Project;
  tab: string;
  changeTab: (tab: string) => void;
  command: (action: string) => void;
  thumb: (a: Asset) => string;
  add: (a: Asset, t?: Clip["track"]) => void;
  edit: (p: Project) => void;
  seek: (frame: number) => void;
  left: number;
  resize: (width: number) => void;
}) {
  const [search, filter] = useState("");
  const openNotes = p.notes.filter((n) => n.status === "open").length;
  return (
    <aside className="pane library">
      <div className="tabs">
        <button aria-pressed={tab === "Media"} onClick={() => changeTab("Media")}>
          <LayoutGrid />
          Media
        </button>
        <button aria-pressed={tab === "Notes"} onClick={() => changeTab("Notes")}>
          <MessageSquareText />
          Notes{openNotes > 0 && <b>{openNotes}</b>}
        </button>
      </div>
      {tab === "Media" ? (
        <>
          <div className="row p-3 gap-2">
            <label className="search">
              <Search />
              <input
                aria-label="Search media"
                value={search}
                placeholder="Search media"
                onChange={(e) => filter(e.target.value)}
              />
            </label>
            <Button className="soft" label="Import media" onClick={() => command("import")}>
              <Plus />
              Import
            </Button>
          </div>
          <div className="grow overflow-auto px-3">
            <div className="assets">
              {p.assets
                .filter((a) => a.name.toLowerCase().includes(search.toLowerCase()))
                .map((a) => (
                  <div className="asset" key={a.id}>
                    <button
                      className={"thumbnail " + (a.kind === "audio" ? "audio" : "")}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData("asset", a.id)}
                      title={"Add " + a.name + " to timeline"}
                      aria-label={"Add " + a.name + " to timeline"}
                      onClick={() => add(a)}
                    >
                      {a.kind === "audio" ? (
                        <Wave peaks={a.peaks.filter((_, i) => i % 5 === 0)} />
                      ) : (
                        <img alt="" src={thumb(a)} />
                      )}
                      <span>{time(a.frames).slice(3, 8)}</span>
                    </button>
                    <div className="filename">
                      {a.kind === "audio" ? <Music2 /> : a.kind === "video" ? <Film /> : <Image />}
                      <span title={a.name}>{a.name}</span>
                      {a.kind === "audio" && (
                        <Button
                          label={"Add " + a.name + " as music"}
                          onClick={() => add(a, "music")}
                        >
                          <Plus />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
            </div>
            {!p.assets.length && (
              <button className="empty" onClick={() => command("import")}>
                <Upload />
                Import recordings, audio or images
              </button>
            )}
          </div>
          <div className="library-foot">
            <button onClick={() => command("card")}>
              <Type />
              Add card
            </button>
            <button onClick={() => command("transcript")}>
              <FileText />
              Transcript
            </button>
          </div>
        </>
      ) : (
        <div className="grow overflow-auto p-3">
          <div className="row mb-3">
            <h3>Review notes</h3>
            <button className="soft" onClick={() => command("note")}>
              <Plus />
              Add note
            </button>
          </div>
          {p.notes.map((n) => (
            <article key={n.id}>
              <button onClick={() => seek(noteFrame(p, n))}>
                {time(noteFrame(p, n))}
                {n.end ? " – " + time(n.end) : n.clip ? " · Clip" : ""}
              </button>
              <p>{n.text}</p>
              <div className="row">
                <select
                  aria-label="Note status"
                  value={n.status}
                  onChange={(e) =>
                    edit({
                      ...p,
                      notes: p.notes.map((m) =>
                        m === n ? { ...m, status: e.target.value as Note["status"] } : m,
                      ),
                    })
                  }
                >
                  {["open", "addressed", "accepted"].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <Button
                  label="Remove note"
                  onClick={() => edit({ ...p, notes: p.notes.filter((m) => m !== n) })}
                >
                  <Trash2 />
                </Button>
              </div>
            </article>
          ))}
          <h3>Beats &amp; phrases</h3>
          {p.markers.map((m) => (
            <div className="row my-2" key={m.id}>
              <button onClick={() => seek(m.at)}>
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
      )}
      <Divider
        axis="left"
        label="Media panel width"
        value={left}
        min={222}
        max={370}
        change={resize}
      />
    </aside>
  );
}
