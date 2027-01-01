"""Output for the native window. Blood owns transport, cue timing and gain selection."""
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import threading

from . import media


PCM = ["-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"]
WAV = ["-c:a", "pcm_s16le", "-f", "wav", "pipe:1"]


def source(root, shared, assets, library, cue):
    index, shared_source = cue["index"], cue["shared"]
    start, duration, delay = cue["offset"], cue["frames"], cue["delay"]
    if (type(shared_source) is not bool or type(cue["music"]) is not bool or
            type(index) is not int or index < 0 or
            any(type(n) is not int or n < 0 for n in (start, duration, delay))):
        raise ValueError("Invalid audio cue")
    base, sources = (shared, library) if shared_source else (root, assets)
    if base is None or index >= len(sources):
        raise ValueError("Invalid preview source")
    asset = sources[index]
    if (start + duration > asset["frames"] or not asset["audio"]
            or not duration or delay > 648000):
        raise ValueError("Invalid preview source")
    return media.source(base, asset["path"])


def mix(sounds, frames, output):
    # Keep each window exactly its scheduled length, including gaps and sources
    # whose last audio packet ends before the rounded video frame boundary.
    inputs, labels = [], ["[silent]"]
    graph = [f"anullsrc=r=48000:cl=stereo,atrim=end_sample={1600*frames}[silent]"]
    for sound in sounds:
        media.add_sound(inputs, graph, labels, sound)
    graph.append("".join(labels)+f"amix=inputs={len(labels)}:duration=first:normalize=0[out]")
    return ["ffmpeg", "-nostdin", "-v", "error", *inputs, "-filter_complex", ";".join(graph),
            "-map", "[out]", "-ar", "48000", "-ac", "2", *output]


def decoder(root, shared, assets, library, cues, *, frames=None, output=WAV):
    """Build one bounded FFmpeg pass using the export filters."""
    if len(cues) > media.MAX_AUDIO_INPUTS or not cues and frames is None:
        raise ValueError("Invalid preview batch")
    sounds = []
    for cue in cues:
        path = source(root, shared, assets, library, cue)
        gain = 0.18 if cue["music"] else 1
        # Seek in whole seconds only on indexed inputs. Leave preroll for
        # decoder/resampler state, then trim on the rebased 48 kHz grid.
        seconds = max(0, cue["offset"] // 30 - 2) if path.suffix.lower() in (
            ".mp4", ".m4a", ".mov", ".wav", ".flac"
        ) else 0
        seek = ["-ss", str(seconds)] if seconds else []
        trim = media.audio_range(cue["offset"] - seconds * 30, cue["frames"])
        sounds.append(dict(input=[*media.input_options(path), *seek, "-i", path], start=cue["delay"],
                           filters=f"{trim},asetpts=PTS-STARTPTS,volume={gain}"))
    if frames is None:
        frames = max(c["delay"] + c["frames"] for c in cues)
    return mix(sounds, frames, output)


def windows(cues):
    """Cut before the next input exceeds the budget, carrying sustained tracks across."""
    end = max(c["delay"] + c["frames"] for c in cues)
    first = 0
    while first < end:
        starts = sorted(c["delay"] for c in cues if c["delay"] + c["frames"] > first)
        stop = starts[media.MAX_AUDIO_INPUTS] if len(starts) > media.MAX_AUDIO_INPUTS else end
        if stop <= first:
            # More than one pass of simultaneous clip audio. Bound the float
            # intermediates to two seconds (under 16 MiB even for 500 clips).
            stop = min(first + 60, end)
        batch = []
        for cue in cues:
            start = max(first, cue["delay"])
            length = min(stop, cue["delay"] + cue["frames"]) - start
            if length > 0:
                batch.append(dict(cue, offset=cue["offset"] + start - cue["delay"],
                                  frames=length, delay=start - first))
        yield stop - first, batch
        first = stop


def commands(root, shared, assets, library, cues, folder):
    if not 0 < len(cues) <= 500:
        raise ValueError("Invalid preview length")
    # Check the complete request before starting ffplay. Resolve each source
    # again in decoder just before opening it, as the file may have changed.
    for cue in cues:
        source(root, shared, assets, library, cue)
    return decode_windows(root, shared, assets, library, cues, folder)


def decode_windows(root, shared, assets, library, cues, folder):
    limit = media.MAX_AUDIO_INPUTS
    for frames, batch in windows(cues):
        if len(batch) <= limit:
            yield decoder(root, shared, assets, library, batch, frames=frames, output=PCM)
            continue
        # Preserve headroom until all overlapping groups have been added.
        sounds = []
        for i in range(0, len(batch), limit):
            path = folder / f"{i}.wav"
            yield decoder(root, shared, assets, library, batch[i:i+limit], frames=frames,
                          output=["-c:a", "pcm_f32le", "-y", path])
            sounds.append(dict(input=[*media.safe, "-i", path], filters="anull", start=0))
        yield mix(sounds, frames, PCM)


@contextmanager
def child(args, **pipes):
    with subprocess.Popen(args, stderr=subprocess.DEVNULL, **pipes) as proc:
        try:
            yield proc
        finally:
            # A decoder can be blocked writing to a full pipe on Pause.
            # Popen.__exit__ closes its handles and waits for it to exit.
            if proc.poll() is None:
                proc.kill()


def wait(proc, stopped, player=None):
    while not stopped():
        if player is not None and player.poll() is not None:
            return "error"
        try:
            return "done" if proc.wait(timeout=.012) == 0 else "error"
        except subprocess.TimeoutExpired:
            pass
    return None


def stream(passes, stopped):
    # Keep one player and one headerless pipe across the whole job. Only
    # FFmpeg writes to the pipe; the monitor remains free to handle Pause.
    player = ["ffplay", "-nodisp", "-autoexit", "-loglevel", "error", "-protocol_whitelist", "pipe",
              "-probesize", "64", "-analyzeduration", "1", "-f", "s16le",
              "-sample_rate", "48000", "-ch_layout", "stereo", "-i", "pipe:0"]
    with child(player, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL) as sink:
        for command in passes:
            if stopped():
                return None
            with child(command, stdin=subprocess.DEVNULL, stdout=sink.stdin) as proc:
                status = wait(proc, stopped, sink)
                if status != "done":
                    return status
        # Only EOF after the final pass lets ffplay drain and exit normally.
        sink.stdin.close()
        return wait(sink, stopped)


def run(done, session, root, shared, assets, library):
    request, queued = session/"monitor.json", session/"monitor-current"
    result = session/"monitor-result"

    def notify(status, serial):
        tmp = session/"monitor-finished"
        tmp.write_text(f"{status}-{serial}", encoding="ascii")
        tmp.replace(result)

    def stopped():
        return done.is_set() or request.exists()

    # A new request (including empty cues for Pause) cancels both children
    # before replacement. Blood also discards late replies by serial.
    while not done.wait(.012):
        if not request.exists():
            continue
        request.replace(queued)
        serial = 0
        try:
            job = json.loads(queued.read_bytes())
            serial = int(job["serial"])
            if not job["cues"]:
                continue
            with TemporaryDirectory(dir=session) as folder:
                passes = commands(root, shared, assets, library, job["cues"], Path(folder))
                status = stream(passes, stopped)
        except (OSError, KeyError, ValueError, TypeError, IndexError, subprocess.SubprocessError):
            status = "error"
        if status and not stopped():
            notify(status, serial)


@contextmanager
def monitor(session, root, shared, assets, library):
    done = threading.Event()
    thread = threading.Thread(target=run, args=(done, session, root, shared, assets, library))
    thread.start()
    try:
        yield
    finally:
        done.set()
        thread.join()
