"""Run Clawcut's current local CLI against the same mono PCM as whisper.cpp."""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from backend import captions

with tempfile.TemporaryDirectory() as folder:
    audio = Path(folder) / "video.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", "16000", "-ac", "1",
                    "-i", "pipe:0", str(audio)], check=True)
    segments = captions.recognize(audio, captions.local_engine())
    print(json.dumps(list(captions.timed_words(segments, 0, 0, float("inf")))))
