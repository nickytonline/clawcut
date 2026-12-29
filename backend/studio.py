"""Local file and FFmpeg worker for the native Blood editor."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

from . import media

BINARY = Path(__file__).resolve().parents[1] / "out" / (
    "clawcut-native.exe" if os.name == "nt" else "clawcut-native")
DEFAULTS = dict(family="System", size=78, subtitleSize=42, weight="Bold", italic=False,
                color="#ffffff", subtitleColor="#cccccc", background="#000000")


def publish(path, data):
    staging = path.with_suffix(".tmp")
    staging.write_bytes(data)
    staging.replace(path)


def open_project(root):
    path = root / "project.json"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 32 << 20:
        raise ValueError("Choose a project folder with a regular project.json")
    project = json.loads(path.read_bytes())
    if project["version"] != 1 or len(project["assets"]) > 500 or len(project["clips"]) > 500:
        raise ValueError("Unsupported Clawcut project")
    for asset in project["assets"]:
        media.source(root, asset["path"])
    for c in project["clips"]:
        if not (1 <= c["frames"] <= 648000 and 0 <= c["offset"] <= 648000 and
                0 <= c["start"] <= 648000):
            raise ValueError("Invalid clip time")
    return project


def preview(root, session, plan, at):
    clip = next((c for c in plan["clips"] if c["track"] == "video"
                 and c["start"] <= at < c["start"] + c["frames"]), None)
    if not clip:
        return bytes(640*360*4)
    portrait = plan["height"] > plan["width"]
    w, h = (360, 640) if portrait else (640, 360)
    still = "card" in clip or clip.get("kind") == "image"
    if "card" in clip:
        path = session / "title.png"
        media.card(path, clip["card"], w, h, clip.get("cardStyle"), clip.get("subtitle"))
    else:
        path = media.source(root, clip["path"])
    elapsed = at - clip["start"]
    # Cache a short run of adjacent frames. Respect holds, fades and timing
    # from the same graph used by export, including at clip boundaries.
    count = min(24, clip["frames"]-elapsed)
    args, seek = (["-loop", "1", "-framerate", 30], 0) if still else media.seek_input(path, clip["offset"])
    graph = media.picture(clip, w, h, 30, seek) + f",trim=start_frame={elapsed}"
    if portrait:
        graph += ",scale=202:360,pad=640:360:(ow-iw)/2:0:color=0x0d101a"
    return media.ff(*media.input_options(path), *args, "-i", path, "-an", "-vf", graph,
                    "-frames:v", count, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1")


def service(root, session, original, job):
    op, rev = job["op"], job["rev"]
    project = {**original, **job["cut"]}
    if op == "save":
        name = f"project-{uuid4().hex[:12]}.json"
        with (root/name).open("x", encoding="utf8") as f:
            json.dump(project, f, indent=2, ensure_ascii=False)
        return "Saved " + name
    paths = {a["id"]: a["path"] for a in original["assets"]}
    plan = job["plan"]
    for c in plan["clips"]:
        if "card" not in c:
            c["path"] = paths[c["asset"]]
    plan["width"], plan["height"] = (1080, 1920) if project["portrait"] else (1920, 1080)
    if op == "export":
        result = media.process(root, dict(op="export", plan=plan, project=project,
                                          options=dict(fps=30, formats=[], source="markers")))
        return "Exported to exports/" + result["version"]
    if op != "frame":
        raise ValueError("Unknown operation")
    at = job["frame"]
    data = preview(root, session, plan, at)
    size = 640*360*4
    if not data or len(data) % size:
        raise ValueError("No picture")
    for i in reversed(range(len(data)//size)):
        publish(session/f"{rev}-{at+i}.rgba", data[i*size:(i+1)*size])
    for old in sorted(session.glob("*.rgba"), key=lambda p: p.stat().st_mtime)[:-72]:
        old.unlink()


def launch(root, session, connect, capture):
    original = open_project(root)
    cut = {k: original[k] for k in ("clips", "portrait", "cards", "markers", "notes") if k in original}
    info = dict(name=original["name"], assets=original["assets"], cut=cut,
                defaults=original.get("cardDefaults", DEFAULTS))
    (session/"input.json").write_text(json.dumps(info), encoding="utf8")
    env = dict(os.environ, CLAWCUT_SESSION=str(session), CLAWCUT_CAPTURE=str(capture or ""))
    args = [BINARY]
    if connect:
        args.append("--connect")
        print("MCP command", json.dumps([str(BINARY), "--mcp", str(session)]), flush=True)
    with subprocess.Popen(args, env=env) as app:
        while app.poll() is None:
            for op in ("save", "export", "frame"):
                path = session/(op+".json")
                if not path.exists():
                    continue
                path.replace(session/"job.json")
                try:
                    job = json.loads((session/"job.json").read_bytes())
                    result = service(root, session, original, job)
                    if result:
                        publish(session/"result", result.encode())
                except Exception as exc:
                    print(exc, file=sys.stderr)
                    publish(session/("error" if op == "frame" else "result"), (op+" failed").encode())
            time.sleep(.01)
    return app.returncode


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("project", type=Path)
    parser.add_argument("--connect", action="store_true", help="Enable local MCP for this session")
    parser.add_argument("--capture", type=Path, help="Capture window frames in a new folder")
    args = parser.parse_args()
    if args.capture:
        args.capture.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix="clawcut-studio-") as tmp:
        return launch(args.project.resolve(strict=True), Path(tmp), args.connect, args.capture)


if __name__ == "__main__":
    sys.exit(main())
