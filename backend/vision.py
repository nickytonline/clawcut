"""Summarize locally decoded timeline pictures. OCR strings never leave this module."""
from collections import defaultdict
from itertools import groupby
from io import BytesIO
import csv
from pathlib import Path
import re
import shutil
import statistics
import subprocess


def tokens(text):
    return set(re.findall(r"[^\W_]{2,}", text.casefold()))


def tighten(frame, box, background):
    # OCR occasionally includes a neighboring title or graphic. On a flat
    # panel, follow the widest uninterrupted run of rows with strong ink.
    from PIL import Image, ImageChops
    x, y, right, bottom = box
    if not background or bottom-y < 48:
        return box
    crop = frame.crop(box)
    diff = ImageChops.difference(crop, Image.new("RGB", crop.size, tuple(background)))
    mask = diff.convert("L").point(lambda v: 255 if v > 55 else 0)
    rows = mask.resize((1, mask.height), Image.Resampling.BOX).tobytes()
    runs = [list(group) for ink, group in groupby(range(len(rows)), key=lambda i: rows[i] > 30)
            if ink]
    if not runs:
        return box
    run = max(runs, key=len)
    if len(run) < mask.height*0.5:
        return box
    return x, y+run[0], right, y+run[-1]+1


def words(frame, executable):
    png = BytesIO()
    # Separate high-contrast titles from gradients. Dark panels need inverted
    # lettering so the recognizer can distinguish adjacent graphic elements.
    gray = frame.convert("L")
    dark = gray.resize((1,1)).getpixel((0,0)) < 128
    gray.point(lambda v: 255 if (v < 128) == dark else 0).save(png, format="PNG")
    result = subprocess.run([executable, "stdin", "stdout", "-l", "eng", "--psm", "11", "tsv"],
                            input=png.getvalue(), capture_output=True, timeout=4)
    if result.returncode:
        raise ValueError("OCR unavailable")
    rows = csv.DictReader(result.stdout.decode("utf-8", errors="replace").splitlines(),
                          delimiter="\t", quoting=csv.QUOTE_NONE)
    for row in rows:
        if row["level"] != "5" or float(row["conf"]) < 50:
            continue
        parts = tokens(row["text"])
        if len(parts) != 1:
            continue
        x, y, w, h = (int(row[key]) for key in ("left", "top", "width", "height"))
        if 0 <= x < x+w <= frame.width and 0 <= y < y+h <= frame.height and h >= 10:
            yield parts.pop(), (x, y, x+w, y+h)


def border(frame, box):
    # Sample the perimeter outside the detected word, ignoring isolated details.
    x, y, right, bottom = box
    xs = range(x, right, max(1, (right-x)//40))
    ys = range(y, bottom, max(1, (bottom-y)//20))
    points = [(i, j) for i in xs for j in (y-5, bottom+4)]
    points += [(i, j) for i in (x-5, right+4) for j in ys]
    samples = [frame.getpixel((i, j)) for i, j in points
               if 0 <= i < frame.width and 0 <= j < frame.height]
    if not samples:
        return None
    color = [int(statistics.median(channel)) for channel in zip(*samples)]
    similar = sum(max(abs(v-c) for v, c in zip(pixel, color)) < 22 for pixel in samples)
    return color if similar >= len(samples)*0.7 else None


def summarize(frames, terms, filename, root=None):
    from PIL import Image, ImageChops
    size = frames[0][1].size
    ocr = shutil.which("tesseract")
    if ocr and root and Path(ocr).resolve().is_relative_to(root):
        ocr = None
    common = set("the and with from this that my name in to on at of me for is clip frame video image remove hide mask text please".split())
    queries, stem = tokens(terms)-common, tokens(Path(filename).stem)-common
    groups = defaultdict(list)
    motion = [0] * 6
    previous = None
    for i, frame in frames:
        small = frame.convert("L").resize((96, 64), Image.Resampling.BOX)
        if previous is not None:
            delta = ImageChops.difference(small, previous).resize((3, 2), Image.Resampling.BOX)
            motion = [max(a, b) for a, b in zip(motion, delta.tobytes())]
        previous = small
        if not ocr:
            continue
        try:
            for word, box in words(frame, ocr):
                x, y, _, _ = box
                # Keep repeated words in different parts of the picture separate.
                candidates = groups[word]
                group = next((g for g in candidates if g[-1][0] != i and
                              abs(g[-1][1][0]-x) <= size[0]*0.06 and
                              abs(g[-1][1][1]-y) <= size[1]*0.12), None)
                if group is None:
                    group = []
                    candidates.append(group)
                background = border(frame, box)
                group.append((i, tighten(frame, box, background), background))
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError, TypeError):
            ocr = None

    regions = []
    for word, groups_for_word in groups.items():
        for group in groups_for_word:
            matched = word in queries or word in stem
            if not matched and len(group) < min(2, len(frames)):
                continue
            # Use the median to reject occasional OCR boxes spanning adjacent artwork.
            left, top, right, bottom = (int(statistics.median(axis))
                                       for axis in zip(*(item[1] for item in group)))
            colors = [item[2] for item in group if item[2]]
            # Span the motion of the title. Ignore a stray wide detection
            # that would mask a neighboring subject.
            boxes = [b for _, b, _ in group if b[2]-b[0] <= 1.2*(right-left)
                     and b[3]-b[1] <= 1.2*(bottom-top)]
            if boxes:
                left, top = min(b[0] for b in boxes), min(b[1] for b in boxes)
                right, bottom = max(b[2] for b in boxes), max(b[3] for b in boxes)
            # Thresholding drops antialiased edge pixels and compression halos.
            # Include a small margin, clamped at the visible canvas edges.
            margin = min(5, max(1, round((bottom-top)*0.04)))
            bounds = [max(0, left-margin), max(0, top-margin),
                      min(size[0], right+margin), min(size[1], bottom+margin)]
            region = dict(box=bounds, seen=[item[0] for item in group],
                          requestMatch=word in queries, filenameMatch=word in stem)
            if colors:
                region["background"] = [int(statistics.median(ch)) for ch in zip(*colors)]
            regions.append(region)
    regions.sort(key=lambda r: (r["requestMatch"], r["filenameMatch"],
                                r["box"][3]-r["box"][1], len(r["seen"])), reverse=True)
    middle = frames[len(frames)//2][1]
    palette = middle.resize((3, 2))
    return dict(width=size[0], height=size[1], samples=[i for i, _ in frames],
                colors=[palette.getpixel((x, y)) for y in range(2) for x in range(3)],
                motion=motion, ocr=bool(ocr), regions=regions[:12])
