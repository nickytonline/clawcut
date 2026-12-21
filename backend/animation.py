"""Host half of an animation job, in a fresh private directory. No guest code."""
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
from PIL import Image, ImageOps

if __package__:
    from .media import ff, probe, picture, input_options
    from .encoding import encode
else:
    from media import ff, probe, picture, input_options
    from encoding import encode


def canvas(size):
    with Image.open("source.img", formats=["JPEG", "PNG", "WEBP"]) as im:
        if im.width * im.height > 16_000_000 or getattr(im, "is_animated", False):
            raise ValueError("Choose a still image up to 16 megapixels")
        oriented = ImageOps.exif_transpose(im).convert("RGBA")
        result = Image.new("RGB", size, "#151824")
        fitted = ImageOps.contain(oriented, size, Image.Resampling.LANCZOS)
        result.paste(fitted, ((size[0]-fitted.width)//2, (size[1]-fitted.height)//2), fitted)
        Path("source.rgb").write_bytes(result.tobytes())


def camera_moves(data):
    # The script controls a normalized camera within the cropped image.
    # Keep the viewport inside the canvas even for extreme pan requests.
    moves = []
    for push, x, y, angle in struct.iter_unpack("<4d", data):
        if not (0 <= push <= 1 and -1 <= x <= 1 and -1 <= y <= 1 and -360 <= angle <= 360):
            raise ValueError("Invalid camera transform")
        margin = push * .1
        moves.append((1 + 2 * margin, -x * margin, -y * margin, angle))
    return moves


def camera(size, moves):
    w, h = size
    source = Image.frombytes("RGB", size, Path("source.rgb").read_bytes())
    helper = Path(__file__).resolve().parents[1] / "out" / "clawcut-camera"
    output = Path("camera.raw")
    if sys.platform == "darwin" and helper.is_file():
        Path("source.rgba").write_bytes(source.convert("RGBA").tobytes())
        try:
            with output.open("xb") as stream:
                subprocess.run([helper, str(w), str(h)], input=json.dumps(moves).encode(),
                               stdout=stream, timeout=45, check=True)
            if output.stat().st_size == 4*w*h*len(moves):
                return "rgba", "Metal"
        except (OSError, subprocess.SubprocessError):
            pass
    with output.open("wb") as stream:
        for zoom, x, y, angle in moves:
            a = math.cos(math.radians(angle))/zoom
            b = math.sin(math.radians(angle))/zoom
            cx, cy = w*(0.5+x), h*(0.5+y)
            matrix = (a, b, w/2-a*cx-b*cy, -b, a, h/2+b*cx-a*cy)
            image = source.transform(size, Image.Transform.AFFINE, matrix, Image.Resampling.BICUBIC)
            stream.write(image.tobytes())
    return "rgb24", "Pillow"


def extract_clip(size, path, clip):
    # Only host-generated FFmpeg filters see the original path and sound.
    count = clip["frames"]
    if clip["kind"] not in ("video", "image") or not 1 <= count <= 300:
        raise ValueError("Expected a video up to ten seconds")
    args = list(input_options(Path(path)))
    if clip["kind"] == "image":
        args += ["-loop", "1", "-framerate", "30"]
    args += ["-i", path, "-map", "0:V:0", "-vf", picture(clip, *size),
            "-frames:v", count, "-pix_fmt", "rgb24", "-f", "rawvideo", "source.rgb"]
    if clip["audio"]:
        start = clip["offset"] * 1600
        args += ["-map", "0:a:0", "-af",
                 f"aresample=48000,atrim=start_sample={start}:end_sample={start + count*1600},asetpts=PTS-STARTPTS",
                 "-ac", "2", "-f", "s16le", "sound.raw"]
    ff(*args)
    if Path("source.rgb").stat().st_size != size[0]*size[1]*3*count:
        raise ValueError("Incomplete clip")


def finish(size, frames, mode, audio, original=False):
    w, h = size
    raw = Path("frames.raw")
    length = frames * (32 if mode == "camera" else w*h*3)
    if raw.stat().st_size != length + (frames*3200 if audio else 0):
        raise ValueError("Incorrect frame count")
    with raw.open("r+b") as f:
        if audio:
            f.seek(length)
            Path("sound.raw").write_bytes(f.read())
            f.truncate(length)
        if mode == "camera":
            f.seek(0)
            moves = camera_moves(f.read())
    pixel, renderer = "rgb24", "OpenShell"
    if mode == "camera":
        pixel, renderer = camera(size, moves)
        raw = Path("camera.raw")
    inputs = ["-f", "rawvideo", "-pixel_format", pixel, "-video_size", f"{w}x{h}",
              "-framerate", 30, "-i", raw]
    if audio:
        inputs.extend(["-f", "s16le", "-ar", 48000, "-ac", 1, "-i", "sound.raw"])
    if original:
        inputs.extend(["-f", "s16le", "-ar", 48000, "-ac", 2, "-i", "sound.raw"])
    video = Path("video.mp4")
    codec = encode(ff, inputs, ["-pix_fmt", "yuv420p", "-c:a", "alac" if original else "aac", "-movflags", "+faststart"], video)
    meta = probe(video)
    if (meta["frames"], meta["width"], meta["height"], meta["audio"]) != (frames, w, h, audio or original):
        raise ValueError("Unexpected animation format")
    # Decode the entire result, including audio, before offering it for review.
    ff("-xerror", "-i", video, "-f", "null", "-")
    print(json.dumps(dict(renderer=renderer, codec=codec)))


if __name__ == "__main__":
    op, orientation = sys.argv[1:3]
    size = (720, 1280) if orientation == "portrait" else (1280, 720)
    if op == "canvas":
        canvas(size)
    elif op == "clip":
        extract_clip(size, sys.argv[3], json.loads(sys.argv[4]))
    elif op == "finish":
        count, mode, audio = sys.argv[3:]
        if not 1 <= int(count) <= 300 or mode not in ("pixels", "camera"):
            raise ValueError("Invalid render")
        finish(size, int(count), mode, audio == "sound", audio == "original")
