"""Local file and FFmpeg worker for the native Blood editor."""
import argparse
import json
import os
import shutil
from uuid import UUID, uuid4
from collections import deque
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from PIL import Image, ImageDraw, ImageOps

from . import media, studio_audio, studio_files

BINARY = Path(__file__).resolve().parents[1] / "out" / (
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
    project = json.loads(raw.decode("utf-8"))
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
        if "options" in job:
            result = studio_files.export(root, project, plan, job["options"])
            if result["status"] == "exported" and job["options"]["rememberResolution"]:
                publish(session/"resolution", result["resolution"].encode())
                result["remembered"] = True
            return result
        result = media.process(root, dict(op="export", plan=plan, project=project,
                                          options=dict(fps=30, formats=[], source="markers")))
        return "Exported to exports/" + result["version"]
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
        # ui.desktop on Linux currently returns Unsupported. Only a local
        # folder command can request a picker; MCP always supplies a path.
        name = job["path"] if "path" in job else studio_files.pick_folder(job["create"])
        if not name:
            return dict(status="cancelled")
        folder = studio_files.folder(name, job["create"])
        doc = open_project(folder)
        publish(session/"candidate", str(folder).encode())
        return dict(status="ready", project=doc)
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


def launch(project, session, connect, capture, shared=None, imports=(), model=None, direct=False):
    while True:
        code = window(project, session, connect, capture, shared, imports, model, direct)
        if code or not (session/"switch").is_file():
            return code
        project = Path((session/"candidate").read_text())
        imports = ()
        # Retire every project-scoped buffer before opening a new window.
        for file in session.iterdir():
            if (file.name not in ("switch", "input.json") and file.is_file()
                    and not file.name.startswith(("request-", "answer-"))):
                file.unlink()
        (session/"switch").replace(session/"opened")


def window(project, session, connect, capture, shared, imports, model, direct):
    root, filename = (project, "project.json") if project.is_dir() else (project.parent, project.name)
    original, raw = read_project(root, filename)
    # Compare against the exact bytes validated here, before --import and
    # JSON normalization. Never accept a save destination from a client.
    publish(session/"baseline", raw)
    if len(original["assets"])+len(imports) > 500:
        raise ValueError("Project asset limit reached")
    for file in imports:
        original["assets"].append(import_file(root, file, file.name))
    try:
        library = list(global_assets(shared))[:500]
    except OSError:
        shared, library = None, []
    (session/"global.json").write_text(json.dumps(library), encoding="utf8")
    if shared:
        (session/"library").touch()
    icons(session)
    publish(session/"input.json", json.dumps(original).encode())
    pending = deque((root, i, asset) for i, asset in enumerate(original["assets"]))
    pending.extend((shared, f"g{i}", a) for i, a in enumerate(library))
    env = dict(os.environ, CLAWCUT_SESSION=str(session), CLAWCUT_PROJECT=str(root), CLAWCUT_CAPTURE=str(capture or ""))
    env["CLAWCUT_MANIFEST"] = str(root/filename)
    env["CLAWCUT_IMPORTED"] = "1" if imports else "0"
    home = Path(os.environ.get("CLAWCUT_STUDIO_HOME", Path.home()/".config"/"clawcut"))
    home.mkdir(parents=True, exist_ok=True, mode=0o700)
    env["CLAWCUT_STUDIO_HOME"] = str(home)
    if sys.platform == "darwin":
        dark = subprocess.run(["defaults", "read", "-g", "AppleInterfaceStyle"],
                              capture_output=True, text=True).stdout.strip() == "Dark"
        env["CLAWCUT_OS_DARK"] = "1" if dark else "0"
    for key, values in [("theme", ("light", "dark", "system")), ("resolution", ("4K", "1080p", "1440p"))]:
        if (home/key).is_file() and (value := (home/key).read_text()) in values:
            env["CLAWCUT_"+key.upper()] = value
    if connect and shutil.which("node") and (BINARY.parent/"model.js").is_file():
        env["CLAWCUT_SERVICES"] = str(BINARY.parents[1]/"desktop"/"studio-services.mjs")
    env["CLAWCUT_DIRECT"] = "1" if direct else "0"
    env["CLAWCUT_AGENT_MODEL"] = model or ""
    env["CLAWCUT_AGENT_HOST"] = str(BINARY.parents[1]/"desktop"/"studio-agent.mjs")
    args = [BINARY]
    if connect:
        args.append("--connect")
        if not (session/"opened").exists():
            print("MCP command", json.dumps([str(BINARY), "--mcp", str(session)]), flush=True)
    picker = None
    with studio_audio.monitor(session, root, shared, original["assets"], library), subprocess.Popen(args, env=env) as app:
        while app.poll() is None:
            if (session/"watch").is_file():
                preview = session/(str(UUID((session/"watch").read_text()))+".mp4")
                (session/"watch").unlink()
                if shutil.which("ffplay") and preview.is_file() and not preview.is_symlink():
                    subprocess.Popen(["ffplay", "-v", "error", "-autoexit", "-window_title",
                                      "Clawcut preview", "-protocol_whitelist", "file", str(preview)],
                                     stdin=subprocess.DEVNULL)
            for key in ("theme", "resolution"):
                if (session/key).exists():
                    publish(home/key, (session/key).read_bytes())
                    (session/key).unlink(missing_ok=True)
            for request in session.glob("work-*"):
                try:
                    request_id = UUID(request.name[5:])
                except ValueError:
                    continue
                stop = session / f"stop-{request_id}"
                try:
                    job = json.loads(request.read_bytes())
                    response = media_job(root, session, original, pending, job,
                                         stopped=lambda: stop.exists() or app.poll() is not None)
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
                picker = subprocess.Popen([sys.executable, "-m", "backend.studio", "--pick-file"],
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
            for op in ("export", "frame"):
                path = session/(op+".json")
                if not path.exists():
                    continue
                path.replace(session/"job.json")
                audition = 0
                try:
                    job = json.loads((session/"job.json").read_bytes())
                    audition = job.get("audition", 0)
                    result = service(root, session, original, job)
                    if result:
                        publish(session/"result", result.encode())
                except Exception as exc:
                    print(exc, file=sys.stderr)
                    if op == "frame":
                        publish(session/"error", str(audition).encode())
                    else:
                        publish(session/"result", b"export failed")
            item = pending.popleft() if pending else None
            if item is not None:
                try:
                    thumbnail(item[0], session, item[1], item[2])
                except (OSError, ValueError, subprocess.SubprocessError):
                    publish(session/f"thumb-{item[1]}.rgba", b"")
            time.sleep(.01)
    if picker is not None:
        with picker:
            picker.terminate()
    return app.returncode


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("project", type=Path, nargs="?")
    parser.add_argument("--global-assets", type=Path, help="Override the shared library for this session")
    parser.add_argument("--new", action="store_true", help="Create a new empty project folder")
    parser.add_argument("--import", dest="imports", action="append", default=[], type=Path)
    parser.add_argument("--direct", action="store_true", help="Allow direct MCP commands for this window")
    parser.add_argument("--connect", action="store_true", help="Enable local MCP for this session")
    parser.add_argument("--openclaw", metavar="MODEL", help="Enable local OpenClaw through OpenShell")
    parser.add_argument("--capture", type=Path, help="Capture window frames in a new folder")
    args = parser.parse_args()
    if args.project is None:
        name = studio_files.pick_folder(args.new)
        if not name:
            return 0
        args.project = Path(name)
    if args.new:
        args.project = studio_files.folder(str(args.project.absolute()), True)
    elif args.project.is_symlink():
        parser.error("Choose a local project folder or manifest")
    if args.capture:
        args.capture.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix="clawcut-studio-") as tmp:
        try:
            shared = studio_files.global_directory(args.global_assets)
        except (OSError, ValueError):
            # An offline shared drive should never prevent local editing.
            shared = None
        return launch(args.project.resolve(strict=True), Path(tmp), args.connect, args.capture, shared, args.imports, args.openclaw, args.direct)


if __name__ == "__main__":
    if sys.argv[1:] == ["--pick-file"]:
        pick_file()
    else:
        sys.exit(main())
