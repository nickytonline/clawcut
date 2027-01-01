"""Temporary Tk and Pillow platform bindings for Windows and Linux."""
import json
from pathlib import Path
import sys

from . import media, studio_files


def panel(job):
    op = job["op"]
    if op == "card":
        clip = job["clip"]
        media.card(Path(job["path"]), clip["card"], job["width"], job["height"],
                   clip.get("cardStyle"), clip.get("subtitle"))
        return ""
    if op == "confirm":
        return "yes" if studio_files.confirm(job["message"]) else ""
    if op in ("new", "folder"):
        return studio_files.pick_folder(op == "new")
    from tkinter import Tk, filedialog
    app = Tk()
    app.withdraw()
    try:
        if op == "file":
            return filedialog.askopenfilename(parent=app, title="Add media")
        if op == "save":
            return filedialog.asksaveasfilename(parent=app, title="Export video",
                                               initialfile=job["message"], defaultextension=".mp4")
        raise ValueError("Unknown panel")
    finally:
        app.destroy()


if __name__ == "__main__":
    print(json.dumps(panel(json.loads(Path(sys.argv[1]).read_bytes()))))
