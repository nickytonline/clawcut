"""Trusted encoder selection. Never derive command line options from a project."""
import os
from pathlib import Path
import subprocess
import sys


def hardware_available():
    if sys.platform != "darwin" or os.getenv("CLAWCUT_VIDEO_ENCODER") == "software":
        return False
    try:
        return subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
            "color=s=1280x720:r=30,format=nv12", "-frames:v", "2",
            "-c:v", "h264_videotoolbox", "-allow_sw", "0", "-f", "null", "-"
        ], timeout=5, capture_output=True).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def encode(ff, inputs, outputs, path, preview=False, *, short_edge=1080):
    # The output directory is always freshly created by the worker. Keep a
    # failed hardware attempt separate from the final, no-overwrite path.
    if hardware_available():
        attempt = Path(path).with_suffix(".hardware.mp4")
        codec = ["-c:v", "h264_videotoolbox", "-allow_sw", "0", "-b:v",
                 "5M" if preview else {1440: "32M", 2160: "60M"}.get(short_edge, "18M"), "-pix_fmt", "yuv420p"]
        try:
            ff(*inputs, *codec, *outputs, attempt)
        except ValueError:
            attempt.unlink(missing_ok=True)
        else:
            attempt.rename(path)
            return "h264_videotoolbox"
    ff(*inputs, "-c:v", "libx264", "-preset", "ultrafast" if preview else "veryfast",
       "-crf", 25 if preview else 17, *outputs, path)
    return "libx264"


if __name__ == "__main__":
    print("Video encoder:", "VideoToolbox" if hardware_available() else "libx264 (CPU)")
