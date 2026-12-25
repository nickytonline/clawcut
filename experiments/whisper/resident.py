"""Control experiment using the current OpenAI Whisper package in one process."""
import json
import struct
import sys

import numpy as np
import whisper

from backend import captions

_, checkpoint = captions.local_engine()
model = whisper.load_model(str(checkpoint), device="cpu")
while header := sys.stdin.buffer.read(4):
    size, = struct.unpack("<I", header)
    if not 0 < size <= 122 * 16000:
        raise ValueError("Unsupported window")
    pcm = np.frombuffer(sys.stdin.buffer.read(size * 4), dtype="<f4").copy()
    result = model.transcribe(pcm, fp16=False, word_timestamps=True, verbose=None)
    words = captions.timed_words(result["segments"], 0, 0, float("inf"))
    print(json.dumps(list(words)), flush=True)
