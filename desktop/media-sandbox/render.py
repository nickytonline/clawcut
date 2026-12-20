"""Run only in a disposable OpenShell instance. Treat ALL stdout as untrusted."""
import json
import math
import os
import resource
import sys
import struct

def limit(which, value):
    _, hard = resource.getrlimit(which)
    if hard != resource.RLIM_INFINITY:
        value = min(value, hard)
    resource.setrlimit(which, (value, value))

limit(resource.RLIMIT_CORE, 0)
limit(resource.RLIMIT_FSIZE, 64 * 1024**2)
limit(resource.RLIMIT_NPROC, 48)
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
    file.write(b"ok")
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
if sys.argv[1:] == ["probe"]:
    print("isolated")
    sys.exit(0)

job = json.loads(sys.stdin.buffer.readline(50000))
width, height = job["width"], job["height"]
frames = job["frames"]
source = Image.frombytes("RGB", (width, height), sys.stdin.buffer.read(width * height * 3))
output = sys.stdout.buffer
sys.stdout = sys.stderr

def synthesize(text, voice="neutral", speed=165):
    return speech.synthesize(text, frames, voice, speed)


scope = dict(source=source, width=width, height=height, frames=frames,
             fps=30, np=np, Image=Image, math=math, cv2=cv2,
             synthesize=synthesize, mouth_motion=speech.mouth_motion)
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
