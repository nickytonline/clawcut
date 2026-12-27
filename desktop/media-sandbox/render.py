"""Run only in a disposable OpenShell instance. Treat ALL stdout as untrusted."""
import ctypes
import errno
import io
import json
import math
import os
import resource
import signal
import struct
import subprocess
import sys
from pathlib import Path


def cgroup(name):
    return (Path("/sys/fs/cgroup") / name).read_text().strip()


# Check the actual Linux controls, not just the driver's requested settings.
# Both aliases must refer to Docker's tmpfs inside this disposable container.
def probe(memory, pids):
    buf = ctypes.create_string_buffer(256)
    if (ctypes.CDLL(None).statfs(b"/dev/shm", buf) != 0
            or ctypes.c_long.from_buffer(buf).value != 0x01021994
            or not all(os.path.samefile(path, "/dev/shm") for path in ("/sandbox", "/tmp"))):
        sys.exit(1)
    # Docker defaults to 64 MiB. Larger tmpfs mounts still charge each
    # allocated page to this sandbox's verified, non-swappable cgroup.
    fs = os.statvfs("/dev/shm")
    capacity = min(memory, fs.f_blocks * fs.f_frsize)
    if not 64 * 1024**2 <= capacity <= 8 * 1024**3:
        sys.exit(1)
    quota, period = map(int, cgroup("cpu.max").split())
    if (quota != 2 * period or int(cgroup("memory.max")) != memory
            or cgroup("memory.swap.max") != "0" or not 0 < int(cgroup("pids.max")) <= pids):
        sys.exit(1)


# A new cgroup starts with zero events. This also catches a child process
# reaching a limit while the Python interpreter survives.
def counter(name, key):
    return int(dict(line.split() for line in cgroup(name).splitlines())[key])


def events():
    if counter("memory.events", "oom_kill"):
        # A large tmpfs can exhaust the cgroup before its own block limit.
        if counter("memory.stat", "shmem") > int(cgroup("memory.max")) // 2:
            return 76
        return 71
    if counter("pids.events", "max"):
        return 72
    return 0


if sys.argv[1:] == ["events"]:
    fs = os.statvfs("/dev/shm")
    print(events() or (75 if fs.f_bavail == 0 or fs.f_favail == 0 else 0))
    sys.exit(0)


def limit(which, value):
    _, hard = resource.getrlimit(which)
    if hard != resource.RLIM_INFINITY:
        value = min(value, hard)
    resource.setrlimit(which, (value, value))

if sys.argv[1:2] not in (["probe"], ["render"]):
    sys.exit(1)
# Only the trusted launcher chooses the hard limit, before reading the script.
file_bytes = int(sys.argv[2])
minimum = 1024**2 if sys.argv[1] == "probe" else 1
if not minimum <= file_bytes <= 2 * 1024**3:
    sys.exit(1)
mount = os.statvfs("/dev/shm")
_, inherited = resource.getrlimit(resource.RLIMIT_FSIZE)
storage = mount.f_blocks * mount.f_frsize
if inherited != resource.RLIM_INFINITY:
    storage = min(storage, inherited)
file_bytes = min(file_bytes, storage, int(cgroup("memory.max")))
if file_bytes < 1:
    sys.exit(1)
limit(resource.RLIMIT_CORE, 0)
limit(resource.RLIMIT_FSIZE, file_bytes)
limit(resource.RLIMIT_NOFILE, 128)
limit(resource.RLIMIT_CPU, 90)
os.umask(0o077)
scratch = "/sandbox/work"
os.makedirs(scratch, mode=0o700, exist_ok=True)
os.chdir(scratch)
for key in ("HOME", "TMPDIR", "TEMP", "TMP", "XDG_CACHE_HOME", "MAGICK_TMPDIR",
            "MAGICK_TEMPORARY_PATH", "OPENCV_TEMP_PATH", "MPLCONFIGDIR"):
    os.environ[key] = scratch
with open("check", "wb") as file:
    file.write(b"x")
try:
    fd = os.open("/clip.z", os.O_WRONLY)
except PermissionError:
    pass
else:
    os.close(fd)
    sys.exit(1)
try:
    open("/clawcut-denied.txt", "rb")
except PermissionError:
    pass
else:
    sys.exit(1)

import numpy as np
from PIL import Image

# Python isolated mode omits the application directory. Only the packaged
# read-only module is importable here, never code from scratch.
sys.path.insert(0, "/usr/local/lib")
import speech

import cv2
cv2.setNumThreads(1)
if sys.argv[1:2] == ["probe"]:
    probe(int(sys.argv[3]), int(sys.argv[4]))
    print(resource.getrlimit(resource.RLIMIT_FSIZE)[1], storage)
    sys.exit(0)

if resource.getrlimit(resource.RLIMIT_FSIZE)[1] != int(sys.argv[2]):
    sys.exit(1)

job = json.loads(sys.stdin.buffer.readline(50000))
width, height = job["width"], job["height"]
frames = job["frames"]
source = Image.frombytes("RGB", (width, height), sys.stdin.buffer.read(width * height * 3))
output = sys.stdout.buffer
sys.stdout = sys.stderr

def synthesize(text, voice="neutral", speed=165):
    return speech.synthesize(text, frames, voice, speed)


# Record the requested length on the failing operation only. A failed later
# chunk reveals nothing about how many more chunks the producer intended.
class TemporaryWriter(io.BufferedWriter):
    def truncate(self, size=None, /):
        target = self.tell() if size is None else size
        try:
            return super().truncate(size)
        except OSError as error:
            error.requested_bytes = target
            raise

    def write(self, data, /):
        # A large initial buffer gives an exact size for this write. Avoid
        # tell() on non-seekable files and ordinary multi-chunk streams.
        length = memoryview(data).nbytes
        whole = length > file_bytes and self.seekable() and self.tell() == 0
        try:
            return super().write(data)
        except OSError as error:
            if whole:
                error.requested_bytes = length
            raise


def render_open(file, mode="r", *args, **kwargs):
    # Keep the native implementation for reads, text, append, special options
    # and libraries. This helper is local to the generated script's scope.
    if mode in ("wb", "xb", "bw", "bx") and not args and not kwargs:
        return TemporaryWriter(io.FileIO(file, mode))
    return open(file, mode, *args, **kwargs)


def file_status(error):
    length = getattr(error, "requested_bytes", None)
    if type(length) is not int or length <= file_bytes:
        return 73
    thresholds = job["fileThresholdBytes"]
    for band, maximum in enumerate(thresholds):
        if length <= maximum:
            return 80 + band
    return 80 + len(thresholds)


scope = dict(open=render_open, source=source, width=width, height=height, frames=frames,
             fps=30, np=np, Image=Image, math=math, cv2=cv2,
             synthesize=synthesize, mouth_motion=speech.mouth_motion)
try:
    exec(compile(job["script"], "<animation>", "exec"), scope)
    for i in range(frames):
        t = i / max(frames - 1, 1)
        if job["mode"] == "camera":
            output.write(struct.pack("<4d", *scope["camera"](t)))
            continue
        frame = scope["frame"](t)
        if not isinstance(frame, Image.Image) or frame.size != source.size:
            raise ValueError("Expected a canvas-sized image")
        output.write(frame.convert("RGB").tobytes())
    if job["audio"]:
        samples = np.asarray(scope["sound"](np.arange(frames * 1600) / 48000), dtype=float)
        if samples.shape != (frames * 1600,):
            raise ValueError("Invalid sound")
        output.write((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
except subprocess.CalledProcessError as exc:
    if "No space left on device" in str(exc.stderr):
        sys.exit(75)
    if (exc.returncode in (-signal.SIGXFSZ, 128 + signal.SIGXFSZ)
            or "File too large" in str(exc.stderr)):
        sys.exit(73)
    if exc.returncode in (-signal.SIGXCPU, 128 + signal.SIGXCPU):
        sys.exit(74)
    raise
except MemoryError:
    sys.exit(71)
except OSError as exc:
    if exc.errno == errno.ENOMEM:
        sys.exit(71)
    if exc.errno == errno.EAGAIN:
        sys.exit(72)
    if exc.errno in (errno.ENOSPC, errno.EDQUOT):
        sys.exit(75)
    if exc.errno == errno.EFBIG:
        sys.exit(file_status(exc))
    raise
sys.exit(events())
