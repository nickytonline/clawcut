"""Local media worker. stdin carries one validated job from the desktop process."""
import base64
from concurrent.futures import ThreadPoolExecutor
import datetime
from functools import partial
from io import BytesIO
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess
import wave
import sys
import tempfile
import time

if __package__:
    from . import captions
    from .encoding import encode
else:
    import captions
    from encoding import encode


def run(*args):
    result = subprocess.run([str(a) for a in args], stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=7200)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace")[-1000:] or "Media tool failed")
    return result.stdout


def ff(*args, control=None):
    command = ["ffmpeg", "-nostdin", "-v", "error", "-n", *args]
    if control is not None:
        return control(list(map(str, command)))
    return run(*command)


def ff_fed(feeds, *args):
    """Run ff while a series of FFmpeg commands write its standard input, one at a time."""
    command = ["ffmpeg", "-nostdin", "-v", "error"]
    deadline = time.monotonic() + 7200
    with tempfile.TemporaryFile() as log:
        encoder = subprocess.Popen([str(a) for a in (*command, "-n", *args)],
                                   stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log)
        failed = False
        try:
            for feed in feeds:
                failed = subprocess.run([str(a) for a in (*command, *feed)], stdin=subprocess.DEVNULL,
                                        stdout=encoder.stdin, stderr=log,
                                        timeout=deadline - time.monotonic()).returncode
                if failed:
                    break
        finally:
            # Even after a failed input, let FFmpeg release its files before
            # retrying. Killing a Windows launcher can leave its child running.
            encoder.stdin.close()
            try:
                status = encoder.wait(timeout=max(0, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                encoder.kill()
                encoder.wait()
                raise
        if failed or status:
            log.seek(max(0, log.seek(0, os.SEEK_END) - 4000))
            raise ValueError(log.read().decode(errors="replace")[-1000:] or "Media tool failed")


def source(root, relative):
    if not re.fullmatch(r"media/[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}", relative):
        raise ValueError("Invalid media path")
    path = root / relative
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError("Media must be a regular project file")
    return path


# Exclude playlists, concat manifests, devices and network inputs.
formats = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,wav,mp3,ogg,flac,aac,png_pipe,jpeg_pipe,webp_pipe"
safe = ["-protocol_whitelist", "file", "-format_whitelist", formats]


def input_options(path, *, validate=False):
    if path.suffix.lower() not in {".jpg", ".jpeg", ".png", ".webp"}:
        return safe
    # FFmpeg can pick the image2 sequence reader for a single JPEG. Identify
    # the actual encoding from the bytes and keep sequence inputs disabled.
    from PIL import Image
    readers = {"JPEG": "jpeg_pipe", "PNG": "png_pipe", "WEBP": "webp_pipe"}
    try:
        with Image.open(path, formats=list(readers)) as image:
            if validate:
                image.load()
            return [*safe, "-f", readers[image.format]]
    except (OSError, ValueError, SyntaxError) as exc:
        raise ValueError("Could not decode this image. Choose a valid JPEG, PNG or WebP file.") from exc


def probe(path, options=None, *, display_size=False):
    if options is None:
        options = input_options(path)
    data = json.loads(run("ffprobe", "-v", "error", *options, "-show_streams",
                          "-show_format", "-of", "json", path))
    video = next((s for s in data["streams"] if s["codec_type"] == "video"
                  and not s["disposition"]["attached_pic"]), {})
    if display_size and video:
        rotation = next((side["rotation"] for side in video.get("side_data_list", [])
                         if "rotation" in side), 0)
        if rotation % 180 == 90:
            video["width"], video["height"] = video["height"], video["width"]
    audio_count = sum(s["codec_type"] == "audio" for s in data["streams"])
    if not (video or audio_count):
        raise ValueError("No playable streams")
    still = data["format"]["format_name"].endswith("_pipe")
    duration = float(video.get("duration") or data["format"].get("duration", 5 if still else 0))
    if duration <= 0:
        raise ValueError("Unknown duration")
    return dict(kind="image" if still else "video" if video else "audio",
                frames=max(1, round(duration * 30)), audio=bool(audio_count),
                **({"audioStreams": audio_count} if video and audio_count else {}),
                width=video.get("width", 0), height=video.get("height", 0), peaks=[])


def inspect_image(data):
    """Decode only bounded still images. No URL, filesystem path or media playlist."""
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return {"error": "missing_pillow"}
    raw = base64.b64decode(data, validate=True)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("Image too large")
    formats = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}
    try:
        with Image.open(BytesIO(raw), formats=list(formats)) as image:
            if image.width * image.height > 16_000_000 or getattr(image, "is_animated", False):
                return {"error": "dimensions"}
            extension = formats[image.format]
            image.load()
            oriented = ImageOps.exif_transpose(image)
    except Image.DecompressionBombError:
        return {"error": "dimensions"}
    except (OSError, ValueError, SyntaxError):
        return {"error": "invalid_image"}
    width, height = oriented.size
    oriented.thumbnail((320, 180))
    thumb = BytesIO()
    oriented.convert("RGB").save(thumb, format="JPEG")
    return dict(extension=extension, width=width, height=height,
                thumbnail=base64.b64encode(thumb.getvalue()).decode("ascii"))


# Restrict uploaded bytes to a matching local container before decoding.
upload_formats = {
    **dict.fromkeys(("mp4", "m4v", "mov", "m4a"), "mov,mp4,m4a,3gp,3g2,mj2"),
    **dict.fromkeys(("webm", "mkv"), "matroska,webm"),
    **{ext: ext for ext in ("wav", "mp3", "aac", "flac", "ogg", "avi")},
}


def aligned_audio(rate=48000):
    # A late audio stream has no samples for the initial gap. Fill it with
    # silence so sample zero matches the source clock before counting samples.
    return f"aresample={rate}:first_pts=0"


def audio_range(offset, frames):
    # Timeline frames are always 1/30 s, even for 60 fps exports.
    return (f"{aligned_audio()},atrim=start_sample={1600*offset}:"
            f"end_sample={1600*(offset+frames)}")


def prepare(root, relative, *, upload=False):
    path = source(root, relative)
    if upload:
        container = upload_formats.get(path.suffix[1:])
        if not container or path.stat().st_size > 8 * 1024 * 1024:
            raise ValueError("Unsupported upload")
        options = ["-protocol_whitelist", "file", "-format_whitelist", container]
    else:
        options = input_options(path, validate=True)
    meta = probe(path, options)
    if upload and (meta["frames"] > 300 * 30 or meta["width"] * meta["height"] > 16_000_000):
        raise ValueError("Upload exceeds duration or size limit")
    if meta["kind"] != "audio":
        ff(*options, "-i", path, "-vf", "scale=320:180:force_original_aspect_ratio=decrease",
           "-frames:v", 1, root / ".clawcut" / (path.stem + ".jpg"))
    if meta["audio"]:
        limit = ["-t", 300] if upload else []
        raw = run("ffmpeg", "-v", "error", *options, "-i", path, *limit, "-vn", "-ac", 1,
                  "-af", aligned_audio(800), "-f", "u8", "pipe:1")
        step = max(1, math.ceil(len(raw) / 600))
        for i in range(0, len(raw), step):
            chunk = raw[i:i+step]
            meta["peaks"].append(round(max(128-min(chunk), max(chunk)-128)/128, 3))
    return meta


def extract_audio(root, job):
    path = source(root, job["path"])
    meta = probe(path)
    stream, key = job["stream"], job["id"]
    if (meta["kind"] != "video" or type(stream) is not int
            or not 0 <= stream < min(256, meta.get("audioStreams", 0))
            or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", key)
            or meta["frames"] > 6 * 3600 * 30):
        raise ValueError("Choose an available video audio stream")
    # Match render's sample grid, padding short soundtracks through the last picture.
    # Publish only after decoding and waveform preparation succeed. Never overwrite.
    samples = meta["frames"] * 1600
    with tempfile.TemporaryDirectory(dir=root / ".clawcut/tmp") as scratch:
        tmp = Path(scratch)
        (tmp / "media").mkdir()
        relative = "media/" + key + ".wav"
        ff("-xerror", *safe, "-i", path, "-map", f"0:a:{stream}", "-vn",
           "-af", f"{aligned_audio()},apad=whole_len={samples},atrim=end_sample={samples}",
           "-ac", 2, "-c:a", "pcm_s24le", "-rf64", "auto", tmp / relative)
        result = prepare(tmp, relative)
        if result["frames"] != meta["frames"]:
            raise ValueError("Extracted audio length does not match the video")
        (root / relative).hardlink_to(tmp / relative)
        return result


def edge_silence(root, job):
    path = source(root, job["path"])
    offset, frames = job["offset"], job["frames"]
    if (type(offset) is not int or type(frames) is not int or offset < 0
            or frames < 1 or offset + frames > 30 * 3600 * 6):
        raise ValueError("Invalid analysis range")
    if not probe(path)["audio"]:
        return {"reason": "no-audio"}
    # Match the render graph's sample range. Use the peak across all channels
    # so opposite stereo phases cannot cancel out and look like silence.
    filters = (f"{audio_range(offset, frames)},asetpts=N/SR/TB,"
               "asetnsamples=n=1600:p=0,"
               "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=Peak_level,"
               "ametadata=mode=print:key=lavfi.astats.Overall.Peak_level:file=-")
    levels = run("ffmpeg", "-nostdin", "-v", "error", "-xerror", *safe, "-i", path,
                 "-map", "0:a:0", "-af", filters, "-f", "null", "-")
    first, last, count = None, None, 0
    pauses = []
    for match in re.finditer(rb"^lavfi\.astats\.Overall\.Peak_level=(\S+)", levels, re.M):
        peak = float(match[1])
        if math.isnan(peak):
            return {"reason": "incomplete"}
        if peak >= -45:
            if first is None:
                first = count
            # A half-second interior pause, with 100 ms left on each side.
            # Times are relative to the clip, with an exclusive end.
            if job["op"] == "review-pauses" and last is not None and count - last - 1 >= 15:
                pauses.append(dict(start=last + 4, end=count - 3))
            last = count
        count += 1
    if count != frames:
        return {"reason": "incomplete"}
    if first is None:
        return {"reason": "silent"}
    if job["op"] == "review-pauses":
        # Match the edge_silence trim thresholds without
        # decoding the same recording twice. Ordinary pause scans stay interior.
        if job.get("includeEdges") is True:
            if first >= 9:
                pauses.insert(0, dict(start=0, end=first - 3))
            if frames - last - 1 >= 9:
                pauses.append(dict(start=last + 4, end=frames))
        return {"ranges": pauses}
    return {"leading": first, "trailing": frames - last - 1}


def card_font(family, size, weight, italic):
    from PIL import ImageFont
    try:
        if family == "System":
            font = ImageFont.truetype("SFNSItalic.ttf" if italic else "SFNS.ttf", size)
            axes = font.get_variation_axes()
            value = {"Regular": 400, "Semibold": 600, "Bold": 700}[weight]
            font.set_variation_by_axes([value if a["name"] == b"Weight" else a["default"]
                                        for a in axes])
            return font
        if family == "Monaspace Krypton":
            face = "SemiBold" if weight == "Semibold" else weight
            if italic:
                face = "Italic" if weight == "Regular" else face + "Italic"
            return ImageFont.truetype("MonaspaceKrypton-" + face + ".otf", size)
        if family not in ("Arial", "Georgia", "Verdana", "Times New Roman", "Courier New"):
            raise ValueError("Unsupported card font")
        face = family + (" Bold" if weight != "Regular" else "") + (" Italic" if italic else "")
        return ImageFont.truetype(face + ".ttf", size)
    except OSError:
        if family != "System":
            return card_font("System", size, weight, italic)
        return ImageFont.load_default(size=size)


def styled_card(text, subtitle, style, portrait, scale):
    """Keep line breaks in 1080p design units and draw glyphs at output resolution."""
    from PIL import Image, ImageDraw
    w, h = (1080, 1920) if portrait else (1920, 1080)
    image = Image.new("RGB", (round(w * scale), round(h * scale)), style["background"])
    draw = ImageDraw.Draw(image)

    def block(value, size, weight, color):
        font = card_font(style["family"], size, weight, style["italic"])
        lines = []
        for paragraph in value.split("\n"):
            line = ""
            for word in paragraph.split():
                candidate = (line + " " + word).strip()
                if line and font.getlength(candidate) > w * .8:
                    lines.append(line)
                    line = ""
                if font.getlength(word) > w * .8:
                    for char in word:
                        if font.getlength(line + char) > w * .8:
                            lines.append(line)
                            line = ""
                        line += char
                else:
                    line = (line + " " + word).strip()
            lines.append(line)
        label = "\n".join(lines)
        options = dict(font=font, align="center", anchor="ma", spacing=round(size * .16))
        _, top, _, bottom = draw.multiline_textbbox((0, 0), label, **options)
        return label, options, top, bottom - top, color, size, weight

    size = style["size"]
    while True:
        blocks = [block(text, size, style["weight"], style["color"])]
        if subtitle:
            small = max(1, round(style["subtitleSize"] * size / style["size"]))
            blocks.append(block(subtitle, small, "Regular", style["subtitleColor"]))
        gap = round(size * .54) if subtitle else 0
        height = sum(b[3] for b in blocks) + gap
        if height <= h * .84 or size <= 1:
            break
        size = max(1, min(size - 1, int(size * h * .84 / height)))
    y = (h - height) // 2
    for label, options, top, height, color, font_size, weight in blocks:
        if scale > 1:
            options["font"] = card_font(style["family"], round(font_size * scale), weight, style["italic"])
            options["spacing"] = round(options["spacing"] * scale)
            top = draw.multiline_textbbox((0, 0), label, **options)[1]
        draw.multiline_text((image.width // 2, round(y * scale) - top), label, color, **options)
        y += height + gap
    return image


def card(path, text, w, h, style=None, subtitle=None):
    from PIL import Image, ImageDraw, ImageFont
    import textwrap
    if style:
        image = styled_card(text, subtitle, style, h > w, max(1, min(w, h) / 1080))
        if image.size != (w, h):
            image = image.resize((w, h), Image.Resampling.LANCZOS)
        image.save(path, format="PNG")
        return
    # Preserve the original layout of cards in older cuts.
    image = Image.new("RGB", (w, h), "#151824")
    draw = ImageDraw.Draw(image)
    size = int(min(w, h)*0.073)
    try:
        font = ImageFont.truetype("Arial Bold.ttf", size)
    except OSError:
        font = ImageFont.load_default(size=size)
    lines = textwrap.fill(text, max(8, int(w*.8/size)))
    draw.multiline_text((w//2, h//2), lines, "white", font=font, anchor="mm", align="center")
    image.save(path, format='PNG')


def picture_bounds(layout, w, h):
    return (w//20*18, h//20*18) if layout == "inset" else (w, h)


def upscaled_sources(root, plan):
    """Check originals once per asset, but consider every placement of that asset."""
    sizes, warnings = {}, {}
    for clip in plan["clips"]:
        if clip["track"] != "video" or "card" in clip:
            continue
        asset = clip["asset"]
        if asset not in sizes:
            meta = probe(source(root, clip["path"]), display_size=True)
            sizes[asset] = meta["width"], meta["height"]
        width, height = sizes[asset]
        w, h = picture_bounds(clip["layout"], plan["width"], plan["height"])
        # Fill scales until both axes cover the canvas. Fit stops at the first edge.
        too_small = any if clip["layout"] == "fill" else all
        if too_small((width < w, height < h)):
            warnings[asset] = dict(asset=asset, width=width, height=height)
    return list(warnings.values())


def seek_input(path, *offsets):
    """Start decoding near the earliest in-point instead of at the start of a long recording.

    Returns input options and the skipped time in whole seconds. Whole seconds
    keep the 30 and 60 fps sampling grids, so the same source frames are chosen.
    """
    seconds = min(offsets) // 30 - 1
    if seconds < 10 or path.suffix.lower() not in {".mp4", ".mov", ".m4v", ".mkv", ".webm"}:
        return [], 0
    data = json.loads(run("ffprobe", "-v", "error", *safe, "-select_streams", "V:0",
                          "-read_intervals", f"{seconds}%+#1", "-show_entries",
                          "packet=pts_time:stream=start_time:format=start_time", "-of", "json", path))
    # Frame zero is the first picture. Decode from the start if it isn't also time zero.
    starts = [part.get("start_time") for part in (*data["streams"], data["format"])]
    if len(starts) != 2 or any(value is None or float(value) != 0 for value in starts):
        return [], 0
    # Containers can seek by decoding order. With reordered frames, the keyframe
    # before a long pause may only be shown after it. Require one already visible.
    shown = [packet.get("pts_time") for packet in data.get("packets", [])]
    if len(shown) != 1 or shown[0] is None or float(shown[0]) > seconds:
        return [], 0
    # An accurate seek discards the picture still on screen at the in-point when
    # a screen recording has no new frame there. Keep everything from the
    # preceding keyframe and let the fps filter choose the visible picture.
    return ["-noaccurate_seek", "-ss", seconds], seconds


def full_range(root, plan):
    """Whether one FFmpeg graph would make the whole video full range.

    FFmpeg 7 and later do if any YUV picture is full range. Older versions,
    which lack this option, convert every picture to limited range.
    """
    if b"color_ranges" not in run("ffmpeg", "-hide_banner", "-h", "filter=format"):
        return False
    for path in {c["path"] for c in plan["clips"] if c["track"] == "video" and "card" not in c}:
        path = source(root, path)
        streams = json.loads(run("ffprobe", "-v", "error", *input_options(path), "-select_streams", "V:0",
                                 "-show_entries", "stream=pix_fmt,color_range", "-of", "json", path))["streams"]
        if not streams:
            raise ValueError(f"No video stream in {path.name}")
        stream = streams[0]
        if stream.get("color_range") == "pc" and re.match(r"yuv|nv|p\d", stream.get("pix_fmt", "")):
            return True
    return False


def picture(c, w, h, fps=30, seek=0, full=False):
    """Keep project edits in 30 fps units, sampling original video at the output rate."""
    c = dict(c, offset=c["offset"] - seek * 30)
    start = ":start_time=0" if seek else ""
    step = fps // 30
    length = c["frames"]
    hold = c.get("openingHold", 0)
    if type(hold) is not int or not 0 <= hold <= 30:
        raise ValueError("Invalid opening hold")
    fill = c["layout"] == "fill"
    sw, sh = picture_bounds(c["layout"], w, h)
    scale = f"scale={sw}:{sh}:force_original_aspect_ratio={'increase' if fill else 'decrease'}:force_divisible_by=2"
    if full:
        scale += ":out_range=pc"
    box = f"crop={w}:{h}" if fill else f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=0x151824"
    fade = ""
    if c["fade"] and length >= 4:
        timing = c.get("cardTiming", {})
        count = min(timing.get("fadeFrames", 9), length//2)
        limit = (length - 1)//2 - count
        if c["fade"] != "out":
            lead = min(timing.get("leadFrames", 0), max(0, limit))
            fade += f",fade=in:s={lead*step}:n={count*step}"
        if c["fade"] != "in":
            tail = min(timing.get("tailFrames", 0), max(0, limit))
            fade += f",fade=out:s={(length-tail-count)*step}:n={count*step}"
    # Only the picture moves its in-point. Keep audio sample offsets intact.
    # A split within a hold can leave just one held frame on the left.
    first = (c["offset"] + hold) * step
    end = max((c["offset"] + length) * step, first + 1)
    pad = f"tpad=start_mode=clone:start={hold*step}," if hold else ""
    length *= step
    sample = f"fps={fps}{start},trim=start_frame={first}:end_frame={end},setpts=PTS-STARTPTS"
    if hold and fps == 60:
        # Resolve the anchor exactly as the 30 fps comparison does. Only the
        # frames after that picture use the finer output sampling grid.
        anchor = c["offset"] + hold
        sample = ("split[opening][motion];"
                  f"[opening]fps=30{start},trim=start_frame={anchor}:end_frame={anchor+1},"
                  "setpts=PTS-STARTPTS,fps=60,trim=end_frame=1[held];"
                  f"[motion]fps=60{start},trim=start_frame={first+1}:end_frame={end},"
                  "setpts=PTS-STARTPTS[rest];"
                  "[held][rest]concat=n=2:v=1:a=0,settb=1/60,setpts=N")
    return (f"{sample},{scale},{box},setsar=1,format=yuv420p,{pad}"
            f"tpad=stop_mode=clone:stop={length},trim=end_frame={length}{fade}")


def inspect_clip(root, job):
    from PIL import Image
    if __package__:
        from .vision import summarize
    else:
        from vision import summarize

    clip = job["clip"]
    count = clip["frames"]
    if clip["kind"] not in ("video", "image") or not 1 <= count <= 300:
        raise ValueError("Select a visual clip up to ten seconds")
    w, h = (720, 1280) if job["portrait"] else (1280, 720)
    path = source(root, clip["path"])
    args, seek = list(input_options(path)), 0
    if clip["kind"] == "image":
        args += ["-loop", "1", "-framerate", "30"]
    else:
        options, seek = seek_input(path, clip["offset"])
        args += options
    points = sorted({0, min(8,count-1), count//4, count//2, 3*count//4, count-1})
    if clip["kind"] == "image" and not clip["fade"]:
        points = [0]
    select = "+".join(f"eq(n\\,{i})" for i in points)
    data = ff(*args, "-i", path, "-map", "0:V:0", "-vf", picture(clip, w, h, seek=seek)+",select="+select,
              "-fps_mode", "passthrough", "-frames:v", len(points), "-pix_fmt", "rgb24",
              "-f", "rawvideo", "-")
    stride = w*h*3
    if len(data) != len(points)*stride:
        raise ValueError("Incomplete picture samples")
    frames = [(at, Image.frombytes("RGB",(w,h),data[i*stride:(i+1)*stride]))
              for i, at in enumerate(points)]
    return summarize(frames, job["question"], job["filename"], root)


def compare_opening(root, job):
    c, hold = job["clip"], job["frames"]
    if (c["kind"] != "video" or type(hold) is not int or
            not 0 <= hold < min(31, c["frames"])):
        raise ValueError("Choose an opening frame within a video clip")
    return compare_clip(root, {**job, "after":dict(c, openingHold=hold)})


def compare_clip(root, job):
    c, after = job["clip"], job["after"]
    start = job.get("start", 0)
    if c["kind"] not in ("video", "image") or type(start) is not int or not 0 <= start < c["frames"]:
        raise ValueError("Invalid comparison target")
    w, h = (288, 512) if job["portrait"] else (512, 288)
    path = source(root, c["path"])
    page = 30
    if job.get("op") == "compare-opening":
        page = max(page, after.get("openingHold", 0) + 10, c.get("openingHold", 0) + 10)
    count = min(c["frames"] - start, page)
    with tempfile.TemporaryDirectory(dir=root/".clawcut/tmp") as tmp:
        args, seek = list(input_options(path)), 0
        if c["kind"] == "image":
            args += ["-loop", "1", "-framerate", "30"]
        elif "render" not in job:
            options, seek = seek_input(path, c["offset"], after["offset"])
            args += options
        args += ["-i", path]
        prefix, left, right = "[0:V]split[a][b];", "[a]", "[b]"
        if "render" in job:
            output = Path(tmp) / "render.mp4"
            output.write_bytes(base64.b64decode(job["render"], validate=True))
            args += [*safe, "-i", output]
            prefix, left, right = "", "[0:V]", "[1:V]"
        elif c["path"] != after["path"]:
            raise ValueError("Comparison source changed")
        window = f",trim=start_frame={start}:end_frame={start+count},setpts=PTS-STARTPTS"
        graph = (f"{prefix}{left}{picture(c, w, h, seek=seek)}{window}[before];"
                 f"{right}{picture(after, w, h, seek=seek)}{window}[after];[before][after]hstack[pair]")
        ff(*args, "-filter_complex", graph, "-map", "[pair]",
           "-frames:v", count, "-q:v", 3, Path(tmp) / "%02d.jpg")
        frames = sorted(Path(tmp).glob("*.jpg"))
        if len(frames) != count:
            raise ValueError("Comparison unavailable")
        return [base64.b64encode(f.read_bytes()).decode("ascii") for f in frames]


# FFmpeg starts threads for every open clip, and rechecks every filter in a
# graph at each step. Larger edits are split so neither grows with the project.
CLIPS_PER_PASS = 25
# The final encoder also takes one input from the picture pipe. Keep this
# budget independent of how small the worker batches are.
MAX_AUDIO_INPUTS = 24
SOUND_PASSES = min(3, os.cpu_count() or 1)


def mix_sounds(sounds, folder):
    """Prefer non-overlapping runs to preserve the original order of addition."""
    runs = []
    for sound in sounds:
        # Limit temporary silence to the duration of the following sound.
        gap = sound["start"] - runs[-1][-1]["end"] if runs else -1
        if 0 <= gap <= sound["end"] - sound["start"] and len(runs[-1]) < CLIPS_PER_PASS:
            runs[-1].append(sound)
        else:
            runs.append([sound])

    # Reserve one input for the picture. With lots of gaps or overlaps the
    # runs above can be singletons. Batch by timeline position in that case.
    if len(runs) > MAX_AUDIO_INPUTS:
        ordered = sorted(sounds, key=lambda sound: sound["start"])
        runs = [ordered[i:i + CLIPS_PER_PASS] for i in range(0, len(ordered), CLIPS_PER_PASS)]

    def mix(number, run):
        if len(run) == 1:
            return run[0]
        start = end = run[0]["start"]
        inputs, graph, labels = [], [], []
        skipped = 0
        gaps = []
        for sound in run:
            # Pack distant clips together on disk. Restore the missing time
            # at the exact sample where the next clip begins in the final mix.
            gap = sound["start"] - end
            if gap > sound["end"] - sound["start"]:
                at = 1600 * (end - start - skipped)
                gaps.append(f"+{1600 * gap}*gte(N,{at})")
                skipped += gap
            add_sound(inputs, graph, labels, sound, start + skipped)
            end = max(end, sound["end"])
        graph.append(f"{''.join(labels)}amix=inputs={len(run)}:duration=longest:normalize=0,"
                     "aformat=channel_layouts=stereo[out]")
        path = folder / f"{number}.wav"
        ff(*inputs, "-filter_complex", ";".join(graph), "-map", "[out]",
           "-c:a", "pcm_f32le", "-rf64", "auto", path)
        filters = "anull"
        if gaps:
            # All cuts are multiples of 1,600 samples. Force a packet boundary
            # there and insert silence at timestamp jumps without stretching.
            filters = (f"asetnsamples=n=1600:p=0,asetpts='N{''.join(gaps)}',"
                       "aresample=48000:async=1:min_hard_comp=0")
        return dict(start=start, end=end, input=[*safe, "-i", path], filters=filters)

    pool = ThreadPoolExecutor(SOUND_PASSES)
    try:
        return list(pool.map(mix, range(len(runs)), runs))
    finally:
        pool.shutdown(cancel_futures=True)


def add_sound(inputs, graph, labels, sound, origin=0):
    # A clip that decodes from its start shares one input with its picture.
    index = sound.get("index")
    if index is None:
        index = inputs.count("-i")
        inputs.extend(sound["input"])
    label = f"[a{len(labels)}]"
    graph.append(f"[{index}:a:0]{sound['filters']},adelay={1600*(sound['start']-origin)}S:all=1{label}")
    labels.append(label)


def render(root, plan, folder, preview, fps=30):
    if type(fps) is not int or fps not in (30, 60):
        raise ValueError("Invalid export frame rate")
    w, h = plan["width"], plan["height"]
    if preview:
        w, h = w//2, h//2
    total = plan["duration"]
    if not total:
        raise ValueError("Add video, a card or an image first")
    count = max(sum(c["track"] == "video" for c in plan["clips"]),
                sum(bool(c.get("audio")) for c in plan["clips"]))
    # Two groups still render faster in one process on short edits.
    split = count > 2 * CLIPS_PER_PASS
    # Every pass must agree on the color range that one graph would have chosen.
    full = split and full_range(root, plan)
    inputs, graph, sounds = [], [], []
    passes = [] if split else [(inputs, graph, [])]
    for i, c in enumerate(plan["clips"]):
        length = c["frames"]
        if "card" in c:
            path = folder / f"card{i}.png"
            card(path, c["card"], w, h, c.get("cardStyle"), c.get("subtitle"))
        else:
            path = source(root, c["path"])
        still = "card" in c or c["kind"] == "image"
        options = input_options(path)
        if still:
            options = [*options, "-loop", "1", "-framerate", fps]
        shared = None
        if c["track"] == "video":
            skip, seek = ([], 0) if still else seek_input(path, c["offset"])
            if split and (not passes or len(passes[-1][2]) == CLIPS_PER_PASS):
                passes.append(([], [], []))
            sources, pictures, video = passes[-1]
            index = sources.count("-i")
            sources.extend([*options, *skip, "-i", path])
            pictures.append(f"[{index}:V]{picture(c, w, h, fps, seek, full)}[v{i}]")
            video.append(f"[v{i}]")
            if not split and not seek:
                shared = index
        if c.get("audio"):
            volume = 0.18 if c["track"] == "music" else 1
            # Audio keeps an unseeked input so its samples, resampling and padding
            # are unchanged. Decoding audio alone is cheap even for long recordings.
            sounds.append(dict(start=c["start"], end=c["start"] + length, index=shared,
                               input=[*options, "-i", path],
                               filters=f"{audio_range(c['offset'], length)},asetpts=PTS-STARTPTS,volume={volume}"))
    tail = total - sum(c["frames"] for c in plan["clips"] if c["track"] == "video")
    if tail > 0:
        if not passes:
            passes.append(([], [], []))
        _, pictures, video = passes[-1]
        pictures.append(f"color=black:s={w}x{h}:r={fps},trim=end_frame={tail*fps//30},setsar=1,"
                        f"{'scale=out_range=pc,' if full else ''}format=yuv420p[tail]")
        video.append("[tail]")
    # Some encoders inherit unknown primaries and transfer from the frames
    # even when the output options specify BT.709.
    colors = "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709"
    for _, pictures, video in passes:
        # A one-frame segment has no timestamp delta for concat to infer its duration.
        pictures.append("".join(video)+f"concat=n={len(video)}:v=1:a=0,settb=1/{fps},setpts=N,{colors}[out]")
    out = folder / "video.mp4"
    with tempfile.TemporaryDirectory(dir=folder) as mixes:
        tool = ff
        if split:
            # One encoder reads every pass, so there are no joins in the video.
            raw = ["-f", "rawvideo", "-pix_fmt", "yuv420p"]
            tool = partial(ff_fed, [[*sources, "-filter_complex", ";".join(pictures), "-map", "[out]",
                                     "-r", fps, *raw, "pipe:1"] for sources, pictures, _ in passes])
            inputs.extend([*raw, "-video_size", f"{w}x{h}", "-framerate", fps, "-i", "pipe:0"])
            graph.append(f"[0:v]setsar=1,{colors}{':range=pc' if full else ''}[out]")
            if len(sounds) > min(CLIPS_PER_PASS, MAX_AUDIO_INPUTS):
                sounds = mix_sounds(sounds, Path(mixes))
        audio = []
        for sound in sounds:
            add_sound(inputs, graph, audio, sound)
        graph.append(f"anullsrc=r=48000:cl=stereo,atrim=end_sample={1600*total}[silent]")
        graph.append("[silent]"+"".join(audio)+f"amix=inputs={len(audio)+1}:duration=first:normalize=0[sound]")
        encode(tool, [*inputs, "-filter_complex", ";".join(graph), "-map", "[out]", "-map", "[sound]"],
               ["-r", fps, "-colorspace", "bt709", "-color_primaries", "bt709",
                "-color_trc", "bt709", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
               out, preview, short_edge=min(w, h))
    return out


def inspect(path, plan, fps=30):
    meta = probe(path)
    checks = []
    for key in ["width", "height", "frames"]:
        expected = plan["duration" if key == "frames" else key]
        if meta[key] != expected:
            raise ValueError(f"Unexpected {key} {meta[key]}, expected {expected}")
    stream = json.loads(run("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=nb_frames,avg_frame_rate,color_space,color_transfer,color_primaries",
                            "-of", "json", path))["streams"][0]
    frames = plan["duration"] * fps // 30
    if stream.get("avg_frame_rate") != f"{fps}/1" or stream.get("nb_frames") != str(frames):
        raise ValueError(f"Expected {frames} frames at {fps} fps")
    checks.append(f"{frames} frames at {fps} fps · {meta['width']} × {meta['height']}")
    colors = ("color_space", "color_transfer", "color_primaries")
    checks.append("BT.709" if all(stream.get(k) == "bt709" for k in colors) else "Review color metadata")
    log = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-i", str(path),
                          "-vf", "scale=160:90,signalstats,metadata=print:key=lavfi.signalstats.YAVG",
                          "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True,
                         timeout=7200, check=True).stderr
    values = [float(x) for x in re.findall(r"YAVG=([\d.]+)", log)]
    black = sum(v < 20 for v in values)
    flashes = sum(abs(b-a)>80 and abs(b-c)>80 and abs(a-c)<30
                  for a,b,c in zip(values,values[1:],values[2:]))
    checks.append(f"{black} dark frames · {flashes} possible flashes" if values else "Luma analysis unavailable")
    loudness = re.findall(r"I:\s+([-\d.]+) LUFS", log)
    checks.append(f"{loudness[-1]} LUFS integrated" if loudness else "Check audio manually")
    for i,c in enumerate(plan["clips"]):
        if c["layout"] == "fill" and c.get("width",0)*plan["height"] != c.get("height",0)*plan["width"]:
            checks.append(f"Check crop on clip {i+1}")
        if c["start"]+c["frames"] > plan["duration"]:
            checks.append(f"Audio clipped at end on {c['track']}")
    return checks


def playback_proxy(root, relative):
    """Prepare a seekable copy only when the desktop cannot decode a source."""
    import uuid
    path = source(root, relative)
    meta = probe(path)
    if meta["kind"] == "image":
        raise ValueError("Expected audio or video")
    tmp = root / ".clawcut/tmp"
    name = uuid.uuid4().hex + ".mp4"
    with tempfile.TemporaryDirectory(dir=tmp) as scratch:
        out = Path(scratch) / name
        inputs = [*input_options(path), "-i", path]
        outputs = ["-c:a", "aac", "-ar", 48000, "-b:a", "192k", "-movflags", "+faststart"]
        if meta["kind"] == "video":
            scale = ("fps=30,scale=w='min(1280,iw)':h='min(1280,ih)':"
                     "force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p")
            encode(ff, [*inputs, "-map", "0:V:0", "-map", "0:a:0?", "-vf", scale],
                   ["-g", 30, *outputs], out, preview=True)
        else:
            ff(*inputs, "-map", "0:a:0", *outputs, out)
        out.rename(tmp / name)
    return name


def process(root, job, *, control=None):
    if job["op"] == "web-document":
        if __package__:
            from .web_document import extract_document
        else:
            from web_document import extract_document
        return extract_document(job)
    root = root.resolve(strict=True)
    for name in [".clawcut", ".clawcut/tmp", "exports"]:
        directory = root/name
        if directory.is_symlink():
            raise ValueError("Unsafe project directory")
        directory.mkdir(exist_ok=True)
    if job["op"] == "transcribe":
        path = source(root, job["path"])
        at, length = job["at"], job["frames"]
        if (type(at) is not int or type(length) is not int or
                not 0 <= at < 648000 or not 1 <= length <= 3600):
            raise ValueError("Invalid transcription window")
        engine = captions.local_engine()
        if not engine:
            return {"unavailable": True}
        if hasattr(os, "nice"):
            try:
                os.nice(10)
            except PermissionError:
                # Some app containers disallow even lowering scheduling priority.
                pass
        start = max(0, at - 30)
        with tempfile.TemporaryDirectory(dir=root/".clawcut/tmp") as tmp:
            audio = Path(tmp) / "video.wav"
            ff(*safe, "-ss", start / 30, "-i", path, "-map", "0:a:0", "-vn",
               "-t", (at + length + 30 - start) / 30, "-af", aligned_audio(16000),
               "-ac", 1, "-ar", 16000, "-c:a", "pcm_s16le", audio, control=control)
            with wave.open(str(audio)) as wav:
                duration_ms = wav.getnframes() * 1000 // wav.getframerate()
                # Only skip exact digital silence, including both overlap regions.
                while block := wav.readframes(65536):
                    if block.count(0) != len(block):
                        break
                else:
                    return []
            return list(captions.timed_words(captions.recognize(audio, engine, control=control),
                                             round(start * 1000 / 30), at * 1000 / 30,
                                             (at + length) * 1000 / 30, duration_ms=duration_ms))
    if job["op"] == "check-resolution":
        return upscaled_sources(root, job["plan"])
    if job["op"] == "proxy":
        return playback_proxy(root, job["path"])
    if job["op"] == "scrub-audio":
        path = source(root, job["path"])
        block = job["block"]
        if type(block) is not int or not 0 <= block < 2160:
            raise ValueError("Invalid scrub audio position")
        # Ten seconds of mono PCM per request, regardless of recording length.
        raw = ff(*safe, "-ss", block * 10, "-i", path, "-map", "0:a:0", "-vn",
                 "-t", 10, "-ac", 1, "-af", aligned_audio(12000), "-f", "s16le", "pipe:1")
        return base64.b64encode(raw).decode("ascii")
    if job["op"] == "preview-card":
        image = BytesIO()
        w, h = (540, 960) if job["portrait"] else (960, 540)
        card(image, job["text"], w, h, job.get("cardStyle"), job.get("subtitle"))
        return base64.b64encode(image.getvalue()).decode("ascii")
    if job["op"] == "inspect-image":
        return inspect_image(job["data"])
    if job["op"] == "inspect-clip":
        return inspect_clip(root, job)
    if job["op"] == "compare-clip":
        return compare_clip(root, job)
    if job["op"] == "compare-opening":
        return compare_opening(root, job)
    if job["op"] == "inspect-media":
        return prepare(root, job["path"], upload=True)
    if job["op"] == "prepare":
        return prepare(root, job["path"])
    if job["op"] == "audio_streams":
        return probe(source(root, job["path"])).get("audioStreams", 0)
    if job["op"] == "extract_audio":
        return extract_audio(root, job)
    if job["op"] in ("edge-silence", "review-pauses"):
        return edge_silence(root, job)
    if job["op"] not in ("preview", "export"):
        raise ValueError("Unknown media operation")
    plan = job["plan"]
    # The desktop owns this folder for an export so it can clean up after a cancellation.
    parent = job.get("scratch", "")
    if not re.fullmatch(r"[a-zA-Z0-9-]*", parent):
        raise ValueError("Invalid scratch folder")
    with tempfile.TemporaryDirectory(dir=root/".clawcut/tmp"/parent) as scratch:
        folder = Path(scratch)
        preview = job["op"] == "preview"
        options = None if preview else job.get("options")
        engine = captions.prepare(options, plan, cached=job.get("speech") is not None) if options else None
        fps = 30 if preview else (options or {}).get("fps", 60)
        path = render(root, plan, folder, preview, fps)
        if preview:
            import uuid
            name = uuid.uuid4().hex+".mp4"
            path.rename(root/".clawcut/tmp"/name)
            return name
        checks = inspect(path, plan, fps)
        extra = {}
        if options and options["formats"]:
            try:
                captions.write_files(path, job, engine)
                extra["sidecars"] = {k: options[k] for k in ("formats", "source")}
            except captions.CaptionError as exc:
                extra["captionError"] = str(exc)
        beats = []
        for m in job["project"]["markers"]:
            if m["kind"] != "beat":
                continue
            if m["at"] >= plan["duration"]:
                checks.append("Beat beyond end of video")
                continue
            ff("-ss", m["at"]/30, "-i", path, "-frames:v", 1, folder/f"beat-{len(beats)}.jpg")
            beats.append(m["at"])
        for png in folder.glob("card*.png"):
            png.unlink()
        files = list(folder.iterdir())
        ready = folder/"version"
        ready.mkdir()
        for item in files:
            item.rename(ready/item.name)
        report = dict(created=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                      checks=checks, beats=beats, project=job["project"], **extra)
        version = 1
        while True:
            dest = root/"exports"/f"v{version:03}"
            if not os.path.lexists(dest):
                report = {**report, "version": dest.name}
                (ready/"report.json").write_text(json.dumps(report, indent=2))
                try:
                    # Publish in one step so a cancelled export never leaves part of a version.
                    ready.rename(dest)
                    return report
                except OSError:
                    if not os.path.lexists(dest):
                        raise
            version += 1


if __name__ == "__main__":
    try:
        job = json.load(sys.stdin)
        control = None
        if job.get("op") == "transcribe":
            if sys.argv[2:] == ["--controlled"]:
                from transcription_control import run_controlled
                control = partial(run_controlled, control=3)
            # Unwind scratch directories if the worker itself is terminated.
            def cancel_transcription(_signum, _stack):
                raise SystemExit(1)
            signal.signal(signal.SIGTERM, cancel_transcription)
        print(json.dumps(process(Path(sys.argv[1]), job, control=control)))
    except Exception as exc:
        sys.exit(str(exc))
