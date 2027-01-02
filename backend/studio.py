"""Local file and FFmpeg worker for the native Blood editor."""
import json
import os
import shutil
from uuid import UUID, uuid4
from collections import deque
from pathlib import Path
import subprocess
import sys
import threading
import time
from PIL import Image, ImageDraw, ImageOps

from . import media, studio_audio, studio_files

BINARY = Path(__file__).resolve().parents[1] / "out" / (
    "Clawcut" if sys.platform == "darwin" else
    "clawcut-native.exe" if os.name == "nt" else "clawcut-native")
PREVIEW = BINARY.with_name("clawcut-preview" + BINARY.suffix)
ART = Path(__file__).resolve().parents[1] / "blood" / "studio"
WIDTH, HEIGHT = 1280, 720


def icons(session):
    names = json.loads((ART/"icons.json").read_bytes())
    with Image.open(ART/"icons.png") as atlas:
        pieces, keys = [], []
        for i, name in enumerate(names):
            x, y = i % 10 * 64, i // 10 * 64
            cell = atlas.crop((x, y, x+64, y+64)).convert("RGBA")
            if not i:
                cell = cell.crop((0, 10, 64, 54)).resize((64, 64))
            pieces.append(cell.tobytes())
            keys.append(name)
            if i:
                white = Image.new("RGBA", cell.size, "white")
                white.putalpha(cell.getchannel("A"))
                pieces.append(white.tobytes())
                keys.append(name+"-white")
            if name in ("Play", "Pause", "Plus", "Trash2", "BookPlus"):
                white = Image.new("RGBA", cell.size, "white")
                white.putalpha(cell.getchannel("A"))
                pieces.append(white.tobytes())
                keys.append(name+"White")
    (session/"icons.json").write_text(json.dumps(keys))
    (session/"icons.rgba").write_bytes(b"".join(pieces))


def thumbnail(root, session, index, asset):
    if asset["kind"] == "audio":
        image = Image.new("RGBA", (240, 150), "#18243c")
        draw = ImageDraw.Draw(image)
        peaks = asset["peaks"]
        if peaks:
            for x in range(0, 240, 3):
                level = round(70*peaks[x*len(peaks)//240])
                draw.line((x, 75-level, x, 75+level), fill="#92c4fc", width=2)
    else:
        path = media.source(root, asset["path"])
        raw = media.ff(*media.input_options(path), "-i", path, "-an", "-vf",
                       "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2",
                       "-frames:v", 1, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1")
        image = ImageOps.fit(Image.frombytes("RGBA", (320, 180), raw), (240, 150))
    publish(session/f"thumb-{index}.rgba", image.tobytes())


def publish(path, data):
    staging = path.with_suffix(".tmp")
    staging.write_bytes(data)
    staging.replace(path)


def open_project(root, filename="project.json"):
    return read_project(root, filename)[0]


def read_project(root, filename):
    path = root / filename
    if (path.parent != root or path.suffix.lower() != ".json" or path.is_symlink()
            or not path.is_file() or path.stat().st_size > 32 << 20):
        raise ValueError("Choose a project folder with a regular project.json")
    raw = path.read_bytes()
    project = json.loads(raw.decode("utf-8-sig"))
    if project["version"] != 1 or len(project["assets"]) > 500 or len(project["clips"]) > 500:
        raise ValueError("Unsupported Clawcut project")
    for asset in project["assets"]:
        media.source(root, asset["path"])
    for c in project["clips"]:
        if not (1 <= c["frames"] <= 648000 and 0 <= c["offset"] <= 648000 and
                0 <= c["start"] <= 648000):
            raise ValueError("Invalid clip time")
    return project, raw


def preview(root, session, plan, rev, at):
    """Resolve the source in the broker. Decoded frames stay in the Blood worker."""
    clip = next((c for c in plan["clips"] if c["track"] == "video"
                 and c["start"] <= at < c["start"] + c["frames"]), None)
    portrait = plan["height"] > plan["width"]
    request = dict(revision=rev, frame=at, portrait=portrait)
    if clip:
        if "card" in clip:
            path = session / "title.png"
            w, h = (HEIGHT, WIDTH) if portrait else (WIDTH, HEIGHT)
            media.card(path, clip["card"], w, h, clip.get("cardStyle"), clip.get("subtitle"))
        else:
            path = media.source(root, clip["path"])
        # Validate still-image bytes and the keyframe before a long seek
        # using the same broker checks as export. Never forward tool flags.
        reader = media.image_reader(path)
        seek = 0 if reader else media.seek_input(path, clip["offset"])[1]
        request["source"] = dict(
            path=str(path), reader=reader, seek=seek, start=clip["start"],
            frames=clip["frames"], offset=clip["offset"], layout=clip["layout"],
            fade=clip["fade"], openingHold=clip.get("openingHold", 0),
            cardTiming=clip.get("cardTiming"),
        )
    subprocess.run([PREVIEW, session], input=json.dumps(request).encode()+b"\n",
                   check=True, timeout=130)


def service(root, session, original, job):
    op, rev = job["op"], job["rev"]
    project = {**original, **job["cut"]}
    paths = {a["id"]: a["path"] for a in original["assets"]}
    plan = job["plan"]
    for c in plan["clips"]:
        if "card" not in c:
            c["path"] = paths[c["asset"]]
    plan["width"], plan["height"] = (1080, 1920) if project["portrait"] else (1920, 1080)
    if op == "export":
        if "assets" in job:
            metadata = {a["id"]: a for a in original["assets"]}
            project["assets"] = [dict(metadata[a["id"]], name=a["name"]) for a in job["assets"]]
        result = studio_files.export(root, project, plan, job["options"])
        if result["status"] == "exported" and job["options"]["rememberResolution"]:
            result["remembered"] = True
        return result
    if op != "frame":
        raise ValueError("Unknown operation")
    preview(root, session, plan, rev, job["frame"])
    for old in sorted(session.glob("[0-9]*-*.rgba"), key=lambda p: p.stat().st_mtime)[:-36]:
        old.unlink()


def global_assets(folder):
    if folder:
        for path in sorted(folder.glob("*.json")):
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 1 << 20:
                continue
            try:
                if str(UUID(path.stem)) != path.stem:
                    continue
                item = json.loads(path.read_bytes())
                if item["id"] == path.stem and item["path"].startswith("media/"+path.stem+"."):
                    media.source(folder, item["path"])
                    yield item
            except (KeyError, TypeError, OSError, ValueError, AttributeError):
                continue


def import_file(root, source, title, *, library=False):
    # Only the user-supplied startup arguments or an existing library entry
    # can choose a source. Never interpret MCP text as a file name.
    if not source.is_file() or source.is_symlink():
        raise ValueError("Choose a regular media file")
    suffix = source.suffix.lower()
    if suffix.lstrip(".") not in {*media.upload_formats, "jpg", "jpeg", "png", "webp"}:
        raise ValueError("Unsupported media type")
    ident = str(uuid4())
    folder = root / "media"
    folder.mkdir(exist_ok=True)
    if folder.resolve() != folder:
        raise ValueError("Unsafe media folder")
    relative = "media/"+ident+suffix
    dest = root/relative
    with dest.open("xb") as target:
        try:
            with source.open("rb") as src:
                shutil.copyfileobj(src, target)
            target.flush()
        except Exception:
            target.close()
            dest.unlink(missing_ok=True)
            raise
    try:
        info = media.process(root, {"op": "prepare", "path": relative})
        if info["frames"] > 648000:
            raise ValueError("Recording exceeds the project limit")
        item = dict(id=ident, name=title[:255], path=relative, **info)
        if library:
            with (root/(ident+".json")).open("x", encoding="utf8") as out:
                json.dump(item, out)
        return item
    except Exception:
        dest.unlink(missing_ok=True)
        raise


def update_entry(folder, source, name=None):
    """Retire a library manifest or update its display name. Keep the media."""
    key = source["id"]
    if str(UUID(key)) != key:
        raise ValueError("Invalid library key")
    entry = folder/(key+".json")
    if entry.is_symlink() or entry.stat().st_size > 1 << 20 or json.loads(entry.read_bytes()) != source:
        raise ValueError("Library entry changed. Reopen the library.")
    if name is None:
        entry.rename(folder/(key+"."+str(uuid4())+".removed"))
    else:
        updated = dict(source, name=name)
        staging = folder/(str(uuid4())+".tmp")
        with staging.open("x", encoding="utf8") as out:
            json.dump(updated, out)
        staging.replace(entry)
        source["name"] = name
    return source


def transfer(root, shared, assets, library, pending, job):
    op, global_source, idx = job["op"], job["shared"], job["index"]
    if type(global_source) is not bool or type(idx) is not int or idx < 0:
        raise ValueError("Unknown source")
    name = job["name"].strip()
    if (op == "rename" and not name) or len(name) > 255:
        raise ValueError("Invalid asset name")
    if op == "extract" and not global_source:
        video = assets[idx]
        if len(assets) >= 500 or video["kind"] != "video" or not video["audio"]:
            raise ValueError("Choose a video with audio")
        if (root/"media").is_symlink():
            raise ValueError("Unsafe media folder")
        (root/"media").mkdir(exist_ok=True)
        ident = str(uuid4())
        info = media.process(root, dict(op="extract_audio", path=video["path"], id=ident, stream=job.get("stream", 0)))
        asset = dict(info, id=ident, path="media/"+ident+".wav", name=name[:240]+" audio",
                     extractedFrom=dict(asset=video["id"], stream=job.get("stream", 0)))
        pending.appendleft((root, len(assets), asset))
        assets.append(asset)
        return asset
    if shared is None or shared.resolve(strict=True) != shared:
        raise ValueError("Global assets folder unavailable")
    if global_source and op in ("delete", "rename"):
        return update_entry(shared, library[idx], name if op == "rename" else None)
    if op not in ("move", "copy") or (op == "move" and global_source):
        raise ValueError("Unknown transfer")
    src, dest = (shared, root) if global_source else (root, shared)
    source, receiving = (library[idx], assets) if global_source else (assets[idx], library)
    if len(receiving) >= 500:
        raise ValueError("Asset limit reached")
    asset = import_file(dest, media.source(src, source["path"]), name, library=not global_source)
    pending.appendleft((dest, ("" if global_source else "g")+str(len(receiving)), asset))
    receiving.append(asset)
    return asset


def pick_file():
    # A separate process keeps the native window responsive while the
    # system picker owns the foreground. MCP has no import operation.
    from tkinter import Tk, filedialog
    app = Tk()
    app.withdraw()
    try:
        print(json.dumps(filedialog.askopenfilename(parent=app, title="Add media")))
    finally:
        app.destroy()


def receive_import(request, root, assets, pending):
    if request.returncode != 0:
        return b"null"
    try:
        path = json.loads(request.stdout.read())
        if not path:
            return b"cancel"
        if len(assets) >= 500:
            raise ValueError("Asset limit reached")
        source = Path(path)
        item = import_file(root, source, source.name)
        pending.appendleft((root, len(assets), item))
        assets.append(item)
        return json.dumps(item).encode()
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return b"null"


def scan_command(args, stopped):
    """Interrupt the current probe or decode, including a single long take."""
    if stopped():
        raise InterruptedError("Pause scan cancelled")
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE) as child:
        deadline = time.monotonic() + 7200
        try:
            while True:
                try:
                    output, errors = child.communicate(timeout=.05)
                    break
                except subprocess.TimeoutExpired:
                    if stopped():
                        raise InterruptedError("Pause scan cancelled") from None
                    if time.monotonic() >= deadline:
                        raise
        finally:
            if child.returncode is None:
                child.kill()
                child.communicate()
        if child.returncode:
            raise ValueError(errors[-1000:].decode(errors="replace") or "Media tool failed")
        return output


def media_job(root, session, original, pending, job, *, stopped=lambda: False):
    assets = original["assets"]
    if job["op"] == "rendered":
        files = job["files"]
        if not 1 <= len(files) <= min(10, 500-len(assets)):
            raise ValueError("Too many scenes")
        prepared = [import_file(root, session/(str(UUID(item["id"]))+".mp4"), item["name"])
                    for item in files]
        for asset in prepared:
            pending.appendleft((root, len(assets), asset))
            assets.append(asset)
        return dict(assets=prepared)
    if job["op"] == "scan":
        # Resolve only project assets. A decode failure aborts the entire batch.
        paths = {a["id"]: a["path"] for a in assets}
        results = []
        for scan in job["scans"]:
            if stopped():
                return dict(status="cancelled")
            results.append(media.process(root, dict(
                op="review-pauses", path=paths[scan["asset"]], offset=scan["offset"],
                frames=scan["frames"], includeEdges=scan["includeEdges"]),
                control=lambda args: scan_command(args, stopped)))
        return dict(results=results)
    if job["op"] == "folder":
        # Only the local folder command requests a picker. MCP always supplies a path.
        name = job["path"] if "path" in job else studio_files.pick_folder(job["create"])
        if not name:
            return dict(status="cancelled")
        folder = studio_files.folder(name, job["create"])
        doc = open_project(folder)
        return dict(status="ready", folder=str(folder), project=doc)
    if job["op"] == "export":
        return service(root, session, original, job)
    if job["op"] == "upload" and len(assets) < 500:
        item = studio_files.upload(root, job)
        pending.appendleft((root, len(assets), item))
        assets.append(item)
        return dict(assets=[item])
    if job["op"] == "recordings":
        # Publish the group together. A failed decode cannot change the
        # indices understood by the window or its thumbnail queue.
        working, staged = list(assets), deque()
        for index in job["indices"]:
            transfer(root, None, working, [], staged, dict(op="extract", index=index, shared=False,
                     name=assets[index]["name"], stream=job["stream"]))
        fresh = working[len(assets):]
        assets.extend(fresh)
        pending.extend(staged)
        return dict(assets=fresh)
    raise ValueError("Invalid media job")


def worker(session, request, stopped):
    name = request["project"] or studio_files.pick_folder(request["create"])
    if not name:
        print("cancel", flush=True)
        return
    project = Path(name)
    if request["create"]:
        project = studio_files.folder(name, True)
    elif project.is_symlink():
        raise ValueError("Choose a local project folder or manifest")
    project = project.resolve(strict=True)
    root, filename = (project, "project.json") if project.is_dir() else (project.parent, project.name)
    original, raw = read_project(root, filename)
    # Compare against the exact bytes validated here, before --import and
    # JSON normalization. Never accept a save destination from a client.
    publish(session/"baseline", raw)
    imports = [Path(path) for path in request["imports"]]
    if len(original["assets"])+len(imports) > 500:
        raise ValueError("Project asset limit reached")
    for file in imports:
        original["assets"].append(import_file(root, file, file.name))
    try:
        shared = studio_files.global_directory(Path(request["library"]) if request["library"] else None)
        library = list(global_assets(shared))[:500]
    except (OSError, ValueError):
        shared, library = None, []
    (session/"global.json").write_text(json.dumps(library), encoding="utf8")
    icons(session)
    publish(session/"input.json", json.dumps(original).encode())
    pending = deque((root, i, asset) for i, asset in enumerate(original["assets"]))
    pending.extend((shared, f"g{i}", a) for i, a in enumerate(library))
    picker = None
    with studio_audio.monitor(session, root, shared, original["assets"], library):
        print(json.dumps(dict(manifest=str(root/filename), library=str(shared or ""))), flush=True)
        while not stopped.wait(.01):
            if (session/"watch").is_file():
                preview = session/(str(UUID((session/"watch").read_text()))+".mp4")
                (session/"watch").unlink()
                if shutil.which("ffplay") and preview.is_file() and not preview.is_symlink():
                    subprocess.Popen(["ffplay", "-v", "error", "-autoexit", "-window_title",
                                      "Clawcut preview", "-protocol_whitelist", "file", str(preview)],
                                     stdin=subprocess.DEVNULL)
            for request in session.glob("work-*"):
                try:
                    request_id = UUID(request.name[5:])
                except ValueError:
                    continue
                stop = session / f"stop-{request_id}"
                try:
                    job = json.loads(request.read_bytes())
                    response = media_job(root, session, original, pending, job,
                                         stopped=lambda: stop.exists() or stopped.is_set())
                except InterruptedError:
                    response = {"status": "cancelled"}
                except Exception as exc:
                    print("Worker failed", type(exc).__name__, file=sys.stderr)
                    response = {"error": True}
                request.unlink()
                done = session / f"done-{request_id}"
                publish(done, json.dumps(response).encode())
                if stop.exists():
                    done.unlink(missing_ok=True)
                    stop.unlink(missing_ok=True)
            if picker is None and (session/"import").exists():
                (session/"import").unlink()
                picker = subprocess.Popen([sys.executable, "-E", "-s", "-B", "-m", "backend.studio", "--pick-file"],
                                          stdout=subprocess.PIPE, text=True)
            if picker is not None and picker.poll() is not None:
                with picker:
                    result = receive_import(picker, root, original["assets"], pending)
                    publish(session/"import-result", result)
                picker = None
            if (session/"transfer.json").exists():
                request = session/"transfer.json"
                try:
                    asset = transfer(root, shared, original["assets"], library, pending,
                                     json.loads(request.read_bytes()))
                    response = json.dumps(asset).encode()
                except (OSError, KeyError, TypeError, ValueError, IndexError, subprocess.SubprocessError):
                    response = b"null"
                request.unlink()
                publish(session/"transfer-result", response)
            path = session/"frame.json"
            if path.exists():
                path.replace(session/"job.json")
                audition = 0
                try:
                    job = json.loads((session/"job.json").read_bytes())
                    if job["op"] != "frame":
                        raise ValueError("Expected a preview frame")
                    audition = job.get("audition", 0)
                    service(root, session, original, job)
                except Exception as exc:
                    print(exc, file=sys.stderr)
                    publish(session/"error", str(audition).encode())
            item = pending.popleft() if pending else None
            if item is not None:
                try:
                    thumbnail(item[0], session, item[1], item[2])
                except (OSError, ValueError, subprocess.SubprocessError):
                    publish(session/f"thumb-{item[1]}.rgba", b"")
    if picker is not None:
        with picker:
            picker.terminate()


def watch_editor(stopped):
    # Blood closes its pipe on switch or quit. EOF also covers a crashed editor.
    try:
        os.read(sys.stdin.fileno(), 1)
    finally:
        stopped.set()


if __name__ == "__main__":
    if sys.argv[1:] == ["--pick-file"]:
        pick_file()
    elif sys.argv[1:] == ["--worker"]:
        job = json.loads(sys.stdin.buffer.readline())
        stopped = threading.Event()
        threading.Thread(target=watch_editor, args=(stopped,), daemon=True).start()
        worker(Path(job["session"]), job["open"], stopped)
    else:
        # Keep existing developer commands working during the migration.
        os.execve(BINARY, [str(BINARY), *sys.argv[1:]], dict(os.environ, CLAWCUT_PYTHON=sys.executable))
