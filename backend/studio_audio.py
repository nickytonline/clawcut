"""Output for the native window. Blood owns transport, cue timing and gain selection."""
from contextlib import contextmanager, ExitStack
import json
import subprocess
import threading

from . import media


def decoder(root, shared, assets, library, cues):
    """Build one local, sample-aligned stereo stream with the export filters."""
    if not 0 < len(cues) <= media.MAX_AUDIO_INPUTS:
        raise ValueError("Choose a smaller preview")
    inputs, graph, labels = [], [], []
    for cue in cues:
        index, shared_source = cue["index"], cue["shared"]
        start, duration, delay = cue["offset"], cue["frames"], cue["delay"]
        if (type(shared_source) is not bool or type(index) is not int or index < 0 or
                any(type(n) is not int or n < 0 for n in (start, duration, delay))):
            raise ValueError("Invalid audio cue")
        base, sources = (shared, library) if shared_source else (root, assets)
        source = sources[index]
        if (base is None or start + duration > source["frames"] or not source["audio"]
                or not duration or delay > 648000):
            raise ValueError("Invalid preview source")
        path = media.source(base, source["path"])
        gain = 0.18 if cue["music"] else 1
        filters = f"{media.audio_range(start, duration)},asetpts=PTS-STARTPTS,volume={gain}"
        sound = dict(input=[*media.input_options(path), "-i", path], filters=filters, start=delay)
        media.add_sound(inputs, graph, labels, sound)
    graph.append("".join(labels)+f"amix=inputs={len(labels)}:duration=longest:normalize=0[out]")
    return ["ffmpeg", "-nostdin", "-v", "error", *inputs, "-filter_complex", ";".join(graph),
            "-map", "[out]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"]


def stop(proc):
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def stream(command, cleanup):
    # ffplay sees only the PCM pipe. It cannot reopen the project source.
    source = cleanup.enter_context(subprocess.Popen(command, stdout=subprocess.PIPE,
                                                   stderr=subprocess.DEVNULL))
    cleanup.callback(stop, source)
    sink = cleanup.enter_context(subprocess.Popen(
        ["ffplay", "-nodisp", "-autoexit", "-loglevel", "error", "-protocol_whitelist", "pipe",
         "-probesize", "64", "-analyzeduration", "1", "-f", "wav", "-i", "pipe:0"],
        stdin=source.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    source.stdout.close()
    cleanup.callback(stop, sink)
    return source, sink


def run(done, session, root, shared, assets, library):
    request, queued = session/"monitor.json", session/"monitor-current"
    result = session/"monitor-result"

    def notify(status, serial):
        tmp = session/"monitor-finished"
        tmp.write_text(f"{status}-{serial}", encoding="ascii")
        tmp.replace(result)

    # A slow frame or export cannot delay Pause. Replace both child processes
    # before starting another stream and discard late replies by serial in Blood.
    with ExitStack() as cleanup:
        active = None
        while not done.wait(.012):
            if request.exists():
                request.replace(queued)
                cleanup.close()
                active = None
                serial = 0
                try:
                    job = json.loads(queued.read_bytes())
                    serial = int(job["serial"])
                    if job["cues"]:
                        command = decoder(root, shared, assets, library, job["cues"])
                        active = stream(command, cleanup)
                except (OSError, KeyError, ValueError, TypeError, IndexError, subprocess.SubprocessError):
                    cleanup.close()
                    notify("error", serial)
            if active and active[1].poll() is not None:
                success = active[1].returncode == 0 and active[0].poll() == 0
                cleanup.close()
                active = None
                notify("done" if success else "error", serial)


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
