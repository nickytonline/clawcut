"""Create upload files from one local transcription or imported timeline phrases."""
from html import escape
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap


class CaptionError(ValueError):
    """A recoverable transcription failure after the video has rendered."""


def prepare(options, plan, *, cached=False):
    formats = options["formats"]
    if (not isinstance(formats, list) or any(f not in ("srt", "vtt", "txt") for f in formats)
            or len(set(formats)) != len(formats) or options["source"] not in ("audio", "markers")):
        raise ValueError("Invalid caption options")
    if not formats or options["source"] == "markers":
        return None
    if not any(c.get("audio") and c["start"] < plan["duration"] for c in plan["clips"]):
        raise ValueError("Add or unmute audio before transcribing.")
    if cached:
        return None
    engine = local_engine()
    if not engine:
        raise ValueError("Install the local Whisper CLI and cache its base model, "
                         "or import a timed transcript before exporting additional files.")
    return engine


def local_engine():
    # Pass an existing checkpoint path, never a model name that can trigger a download.
    cli = shutil.which("whisper")
    cache = Path(os.getenv("XDG_CACHE_HOME") or Path.home() / ".cache")
    model = cache / "whisper" / "base.pt"
    return (cli, model.absolute()) if cli and model.is_file() else None


def recognize(video, engine, *, control=None):
    cli, model = engine
    # Whisper's intermediate JSON includes words and tokens. Never publish it.
    with tempfile.TemporaryDirectory(dir=video.parent) as tmp:
        try:
            args = [cli, str(video), "--model", str(model), "--output_format", "json",
                    "--output_dir", tmp, "--verbose", "False", "--fp16", "False",
                    "--word_timestamps", "True"]
            if control is None:
                subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, check=True, timeout=7200)
            else:
                control(args)
            result = json.loads((Path(tmp) / "video.json").read_text(encoding="utf-8"))
            return result["segments"]
        except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError, OverflowError) as exc:
            raise CaptionError("Local transcription failed. Check Whisper and its base model.") from exc


def transcribe(video, engine):
    return list(speech_cues(recognize(video, engine)))


def timed_words(segments, origin, first, last, *, duration_ms):
    # Overlap gives the recognizer context. Assign a word to the window
    # containing its midpoint. Times are absolute source milliseconds.
    for segment in segments:
        words = segment.get("words") or [dict(start=segment["start"], end=segment["end"],
                                             word=segment["text"])]
        for word in words:
            start = origin + max(0, round(word["start"] * 1000))
            end = origin + min(duration_ms, round(word["end"] * 1000))
            if start < end and first <= (start + end) / 2 < last and word["word"].strip():
                yield dict(start=start, end=end, text=word["word"])


def speech_cues(segments):
    for segment in segments:
        # Keep short segments intact. Split long ones only at measured word boundaries.
        words = segment.get("words")
        if not words:
            yield round(segment["start"] * 1000), round(segment["end"] * 1000), segment["text"]
            continue
        start, end, text = 0, 0, ""
        for word in words:
            left, right = round(word["start"] * 1000), round(word["end"] * 1000)
            if text and end > start and (len(text + word["word"]) > 80 or right - start > 6000
                                         or left - end > 1000):
                yield start, end, text
                text = ""
            if not text:
                start = left
            end = right
            text += word["word"]
        yield start, end, text


def marker_cues(markers, fps):
    phrases = {}
    for marker in markers:
        if marker["kind"] == "phrase" and marker["text"].strip():
            start = round(marker["at"] * 1000 / fps)
            phrases.setdefault(start, []).append(marker["text"])
    starts = sorted(phrases)
    for i, start in enumerate(starts):
        # Imported phrases have no end time. Avoid holding a phrase across a long pause.
        end = start + 6000
        if i + 1 < len(starts):
            end = min(end, starts[i + 1])
        yield start, end, " ".join(phrases[start])


def timestamp(ms, separator):
    hours, remainder = divmod(ms, 3600000)
    minutes, remainder = divmod(remainder, 60000)
    seconds, millis = divmod(remainder, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02}{separator}{millis:03}"


def serialize(cues, fmt):
    if fmt == "txt":
        return "".join(text + "\n" for _, _, text in cues)
    vtt = fmt == "vtt"
    separator = "." if vtt else ","
    blocks = ["WEBVTT"] if vtt else []
    for i, (start, end, text) in enumerate(cues, 1):
        timing = f"{timestamp(start, separator)} --> {timestamp(end, separator)}"
        lines = textwrap.fill(text, 42, break_long_words=False, break_on_hyphens=False)
        body = escape(lines, quote=False) if vtt else lines
        blocks.append(("" if vtt else f"{i}\n") + timing + "\n" + body)
    return "\n\n".join(blocks) + "\n\n"


def write_files(video, job, engine):
    fps = job["plan"]["fps"]
    duration = round(job["plan"]["duration"] * 1000 / fps)
    if job.get("speech") is not None and job["options"]["source"] == "audio":
        # Preserve clip boundaries and the CLI's original word spacing.
        raw = speech_cues(job["speech"])
    else:
        raw = (transcribe(video, engine) if engine else
               marker_cues(job["project"]["markers"], fps))
    cues = []
    previous = 0
    for start, end, text in raw:
        start, end = max(previous, start), min(duration, end)
        text = " ".join(text.split())
        if start < end and text:
            cues.append((start, end, text))
            previous = end
    if not cues:
        raise CaptionError("No speech detected." if engine else "No transcript phrases within the video.")
    for fmt in job["options"]["formats"]:
        video.with_suffix("." + fmt).write_text(serialize(cues, fmt), encoding="utf-8", newline="\n")
