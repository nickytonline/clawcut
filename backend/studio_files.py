"""File and media operations for the native window. No client protocol here."""
import base64
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
from uuid import uuid4

from . import media


def folder(name, create):
    path = Path(name).expanduser()
    if not path.is_absolute() or path.is_symlink() or path.parent == path:
        raise ValueError("Choose a local folder")
    path = path.parent.resolve(strict=True) / path.name
    if create:
        path.mkdir(exist_ok=True)
        if any(path.iterdir()) or not 1 <= len(path.name) <= 160:
            raise ValueError("Choose an empty project folder")
        doc = dict(version=1, name=path.name, assets=[], clips=[], portrait=False, notes=[], markers=[])
        with (path/"project.json").open("x", encoding="utf8") as out:
            json.dump(doc, out)
    return path.resolve(strict=True)


def upload(root, job):
    name = job["name"]
    if not name.strip() or any(c in name for c in "/\\:\0\r\n") or len(name) > 255:
        raise ValueError("Invalid media name")
    data = base64.b64decode(job["data"], validate=True)
    if not 0 < len(data) <= 8 << 20:
        raise ValueError("Invalid upload size")
    if job["image"]:
        suffix = media.inspect_image(job["data"])["extension"]
        name = re.sub(r"\.(?:png|jpe?g|webp)$", "", name, flags=re.I) + "." + suffix
    else:
        suffix = Path(name).suffix.lower().lstrip(".")
        if suffix not in media.upload_formats:
            raise ValueError("Unsupported media format")
    key = str(uuid4())
    relative = f"media/{key}.{suffix}"
    dest = root / relative
    dest.parent.mkdir(exist_ok=True)
    if dest.parent.resolve() != dest.parent:
        raise ValueError("Invalid project media folder")
    with dest.open("xb") as out:
        out.write(data)
    try:
        info = media.process(root, dict(op="prepare" if job["image"] else "inspect-media", path=relative))
        if not 1 <= info["frames"] <= 648000 or (info["kind"] == "image") != job["image"]:
            raise ValueError("Invalid recording")
        return dict(info, name=name[:255], id=key, path=relative)
    except Exception:
        dest.unlink(missing_ok=True)
        raise


def confirm(message):
    from tkinter import Tk, messagebox
    app = Tk()
    app.withdraw()
    try:
        return messagebox.askyesno("Export video", message, parent=app, default="no")
    finally:
        app.destroy()


def destination(name, path):
    filename = re.sub(r'[^\w .-]', "_", name).strip(". ")[:180] or "Clawcut"
    if not path:
        from tkinter import Tk, filedialog
        app = Tk()
        app.withdraw()
        try:
            path = filedialog.asksaveasfilename(parent=app, title="Export video",
                                               initialfile=filename+".mp4", defaultextension=".mp4")
        finally:
            app.destroy()
        if not path:
            return None
    dest = Path(path).expanduser()
    if not dest.is_absolute() or dest.is_symlink():
        raise ValueError("Choose an absolute destination")
    if dest.is_dir():
        dest = dest / (filename + ".mp4")
    if dest.suffix.lower() != ".mp4" or dest.parent.resolve(strict=True) != dest.parent:
        raise ValueError("Choose a local MP4 path")
    return dest


def export(root, project, plan, options):
    width = {"1080p": 1920, "1440p": 2560, "4K": 3840}[options["resolution"]]
    dimensions = (width, width*9//16)
    plan["width"], plan["height"] = dimensions[::-1] if project["portrait"] else dimensions
    dest = destination(project["name"], options.get("path"))
    if not dest:
        return {"status": "cancelled"}
    settings = {k: options[k] for k in ("formats", "source", "fps")}
    if not set(settings["formats"]) <= {"vtt", "srt", "txt"}:
        raise ValueError("Invalid caption format")
    outputs = [dest] + [dest.with_suffix("."+fmt) for fmt in settings["formats"]]
    existing = {}
    for file in outputs:
        if file.is_symlink() or file.exists() and not file.is_file():
            raise ValueError("Unsafe export destination")
        if file.exists():
            existing[file] = file.stat()
    if existing and not confirm("Replace these files?\n" + "\n".join(map(str, existing))):
        return {"status": "cancelled"}
    if media.upscaled_sources(root, plan) and not confirm(
            "Some media is smaller than the output resolution. Export with upscaling?"):
        return {"status": "cancelled"}
    report = media.process(root, dict(op="export", plan=plan, project=project, options=settings))
    version = root / "exports" / report["version"]
    formats = report.get("sidecars", {}).get("formats", [])
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        staged = {}
        for file in outputs:
            if file != dest and file.suffix[1:] not in formats:
                continue
            source = version / ("video" + file.suffix.lower())
            staged[file] = Path(tmp) / source.name
            shutil.copyfile(source, staged[file])
        for file, copy in staged.items():
            if file in existing:
                if file.is_symlink() or file.stat() != existing[file]:
                    raise ValueError("Destination changed")
                os.replace(copy, file)
            else:
                file.hardlink_to(copy)
    return dict(status="exported", version=report["version"], filename=dest.name,
                resolution=options["resolution"], fps=settings["fps"], formats=formats,
                captionError="captionError" in report, remembered=False)
