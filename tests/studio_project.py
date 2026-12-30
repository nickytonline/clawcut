"""Build a portable demo from original graphics without any personal media."""
import json
from pathlib import Path
import subprocess
import sys
from PIL import Image, ImageDraw

from backend.media import card_font


def sample(root):
    media = root/"media"
    media.mkdir(parents=True)
    assets, clips = [], []
    for index, (slug, title, accent) in enumerate([
        ("overview", "Overview", "#70e5c3"), ("traffic", "Referrals", "#fea98e"),
        ("reports", "Weekly report", "#c0b2ff")
    ]):
        image = Image.new("RGB", (1280, 720), "#20243c")
        draw = ImageDraw.Draw(image)
        draw.rounded_rectangle((52, 40, 1228, 680), 32, "#101524")
        def text(x, y, value, size, color="white"):
            draw.text((x, y), value, font=card_font("System", size, "Bold", False), fill=color)
        text(106, 86, "F L I G H T    /    ANALYTICS", 19, accent)
        text(106, 138, title, 49)
        text(960, 154, "Last 7 days", 25, "#abb5d3")
        for j, (name, value) in enumerate([("VISITS", "12,854"), ("SIGNUPS", "1,304"), ("RETENTION", "82%")]):
            left = 106 + 361*j
            draw.rounded_rectangle((left, 230, left+338, 357), 20, "#242b44")
            text(left+24, 252, name, 18, "#afbada")
            text(left+24, 283, value, 38)
        for bar in range(28):
            x = 107 + 38*bar
            height = 34 + 4*bar + (bar*83+index*55) % 96
            draw.rounded_rectangle((x, 614-height, x+23, 614), 9, accent if bar >= 19 else "#48567e")
        image.save(media/(slug+".png"))
        kind = "image"
        path = "media/"+slug+".png"
        if index == 0:
            path = "media/overview.mp4"
            kind = "video"
            subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", media/"overview.png",
                            "-vf", "zoompan=z='1+on*0.0015':x=0:y=0:d=120:s=1280x720:fps=30",
                            "-c:v", "libx264", "-pix_fmt", "yuv420p", root/path], check=True)
        assets.append(dict(id=slug, name=title, path=path, kind=kind, frames=120, audio=False,
                           width=1280, height=720, peaks=[]))
        clips.append(dict(id="clip-"+slug, asset=slug, track="video", start=0, offset=0,
                          frames=120, layout="fit", muted=False, fade=False))
    project = dict(version=1, name="Flight analytics", portrait=False, clips=clips,
                   assets=assets, notes=[], markers=[])
    (root/"project.json").write_text(json.dumps(project))


if __name__ == "__main__":
    sample(Path(sys.argv[1]))
