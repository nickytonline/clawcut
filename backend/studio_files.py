"""File and media operations for the native window. No client protocol here."""
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from uuid import uuid4

from . import media


def documents():
    if sys.platform == "win32":
        import ctypes
        buf = ctypes.create_unicode_buffer(260)
        # CSIDL_PERSONAL follows a redirected Documents folder.
        if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf) == 0:
            return Path(buf.value)
    elif sys.platform.startswith("linux") and shutil.which("xdg-user-dir"):
        try:
            output = subprocess.check_output(["xdg-user-dir", "DOCUMENTS"], text=True, timeout=2)
            if Path(output.strip()).is_absolute():
                return Path(output.strip())
        except (OSError, subprocess.SubprocessError):
            pass
    return Path.home()/"Documents"


def settings_directory():
    if "CLAWCUT_STUDIO_HOME" in os.environ:
        return Path(os.environ["CLAWCUT_STUDIO_HOME"])
    if sys.platform == "darwin":
        return Path.home()/"Library"/"Application Support"/"Clawcut"
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA", Path.home()/"AppData"/"Roaming"))/"Clawcut"
    return Path(os.environ.get("XDG_CONFIG_HOME", Path.home()/".config"))/"Clawcut"


def global_directory(override=None):
    """Reuse the desktop choice. Only the default library is created implicitly."""
    path = override
    if path is None:
        try:
            settings = json.loads((settings_directory()/"settings.json").read_bytes())
            chosen = settings.get("globalAssetsDirectory") if isinstance(settings, dict) else None
            if isinstance(chosen, str) and Path(chosen).is_absolute():
                path = Path(chosen)
        except (FileNotFoundError, ValueError):
            pass
    if path is None:
        path = documents()/"Clawcut"/"global-assets"
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
    if path.is_symlink() or not path.is_dir():
        raise ValueError("Global assets folder unavailable")
    return path.resolve(strict=True)


def pick_folder(create):
    from tkinter import Tk, filedialog
    app = Tk()
    app.withdraw()
    try:
        title = "Choose an empty project folder" if create else "Open project folder"
        return filedialog.askdirectory(title=title, parent=app, mustexist=True)
    finally:
        app.destroy()


def folder(name, create):
    path = Path(name).expanduser()
    if not path.is_absolute() or path.is_symlink() or path.parent == path:
        raise ValueError("Choose a local folder")
    path = path.parent.resolve(strict=True) / path.name
    if create:
        if not 1 <= len(path.name.strip()) <= 100:
            raise ValueError("Choose a project name of 1 to 100 characters")
        path.mkdir(mode=0o700, exist_ok=True)
        if any(path.iterdir()):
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
