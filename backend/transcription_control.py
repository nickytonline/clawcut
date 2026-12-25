"""Run a background media tool while the broker owns the control pipe."""
import os
import select
import signal
import subprocess
import time


def command(control):
    value = os.read(control, 1)
    if value not in (b"P", b"R"):
        raise InterruptedError("Transcription cancelled")
    return value


def wait_for_resume(control):
    while command(control) != b"R":
        pass


def run_controlled(args, control, *, timeout=7200):
    # Playback may have started before spawning, or between FFmpeg and Whisper.
    while select.select([control], [], [], 0)[0]:
        if command(control) == b"P":
            wait_for_resume(control)
    # Only the tool group stops. This parent must be able to observe a lost
    # broker even during a long hold, and unwind the temporary directories.
    with subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                          stderr=subprocess.PIPE, start_new_session=True) as child:
        deadline = time.monotonic() + timeout
        errors = b""
        try:
            while child.poll() is None:
                wait = deadline - time.monotonic()
                if wait <= 0:
                    raise subprocess.TimeoutExpired(args, timeout)
                # stderr normally closes at exit. If a tool closes it early,
                # poll for completion while still listening for cancellation.
                readers = [control]
                if not child.stderr.closed:
                    readers.append(child.stderr)
                else:
                    wait = min(0.1, wait)
                ready, _, _ = select.select(readers, [], [], wait)
                if control in ready and command(control) == b"P":
                    os.killpg(child.pid, signal.SIGSTOP)
                    stopped = time.monotonic()
                    wait_for_resume(control)
                    os.killpg(child.pid, signal.SIGCONT)
                    deadline += time.monotonic() - stopped
                if child.stderr in ready:
                    data = os.read(child.stderr.fileno(), 8192)
                    if not data:
                        child.stderr.close()
                    errors = (errors + data)[-1000:]
            if child.returncode:
                raise subprocess.CalledProcessError(child.returncode, args, stderr=errors)
        finally:
            if child.returncode is None:
                # SIGKILL also releases a stopped group. Scratch cleanup belongs
                # to this parent, which never joins the tool's process group.
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
