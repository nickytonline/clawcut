"""Exercise the native monitor without an audio device or a display."""
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch
import wave

from backend import media, studio_audio


def frame(level):
    # A right-channel impulse marks the exact first sample of every frame.
    return struct.pack("<hh", level, level) + struct.pack("<hh", level, 0) * 1599


def cue(delay, offset=0, frames=1, music=False):
    return dict(index=0, shared=False, offset=offset, frames=frames, delay=delay, music=music)


class TestAudioMonitor(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        (self.root/"media").mkdir()
        self.path = self.root/"media"/"levels.wav"

    def recording(self, levels):
        with wave.open(str(self.path), "wb") as wav:
            wav.setparams((2, 2, 48000, 0, "NONE", ""))
            wav.writeframes(b"".join(map(frame, levels)))
        self.assets = [dict(path="media/levels.wav", **media.probe(self.path))]

    def commands(self, cues):
        return studio_audio.commands(self.root, None, self.assets, [], cues, self.root)

    def listen(self, cues):
        # Substitute just the output device. Capture exactly what ffplay sees
        # across every real FFmpeg process, including any misplaced WAV headers.
        output = self.root/"captured.pcm"
        spawn = subprocess.Popen
        players, inputs = [], []

        def capture(args, **kwargs):
            if args[0] == "ffplay":
                players.append(args)
                args = [sys.executable, "-c",
                        "import sys; open(sys.argv[1], 'wb').write(sys.stdin.buffer.read())", output]
            else:
                inputs.append(args.count("-i"))
            return spawn(args, **kwargs)

        with patch.object(subprocess, "Popen", side_effect=capture):
            self.assertEqual(studio_audio.stream(self.commands(cues), lambda: False), "done")
        self.assertEqual(len(players), 1)
        self.assertEqual(players[0][-2:], ["-i", "pipe:0"])
        self.assertNotIn(self.path, players[0])
        self.assertGreater(len(inputs), 1)
        self.assertLessEqual(max(inputs), media.MAX_AUDIO_INPUTS)
        return output.read_bytes()

    def test_unsorted_cuts_gaps_offsets_and_music_across_two_joins(self):
        self.recording([100 * (i + 1) for i in range(60)])
        cues = [cue(3, offset=1, frames=55, music=True)]
        expected = [0] * 3 + [18 * i for i in range(2, 57)]
        for i in [*range(2, 25), *range(29, 55)]:
            cues.append(cue(i, offset=55-i))
            expected[i] += 100 * (56-i)
        pcm = self.listen(cues[::-1])
        self.assertEqual(pcm, b"".join(map(frame, expected)))

    def test_late_offset_keeps_every_sample_across_a_window_boundary(self):
        levels = [10 * i for i in range(390)]
        self.recording(levels)
        cues = [cue(0, offset=331, frames=52)]
        cues.extend(cue(i, offset=1) for i in range(24))
        expected = [frame(v + (10 if i < 24 else 0)) for i, v in enumerate(levels[331:383])]
        self.assertEqual(self.listen(cues), b"".join(expected))

    def test_simultaneous_cues_keep_float_headroom_until_the_final_mix(self):
        self.recording([2000, -20000])
        # The first group alone exceeds the range of signed 16-bit samples.
        pcm = self.listen([cue(1)] * 24 + [cue(1, offset=1)])
        self.assertEqual(pcm, frame(0) + frame(28000))

    def test_project_limit_and_validation_cover_later_passes(self):
        self.recording([100])
        cues = [cue(i) for i in range(500)]
        windows = list(studio_audio.windows(cues))
        self.assertEqual(sum(length for length, _ in windows), 500)
        self.assertEqual(sum(len(batch) for _, batch in windows), 500)
        self.assertLessEqual(max(len(batch) for _, batch in windows), media.MAX_AUDIO_INPUTS)
        self.assets.append(dict(self.assets[0], path="../outside.wav"))
        for invalid in (dict(index=1), dict(shared=True), dict(offset=1), dict(music=1)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.commands(cues[:25] + [dict(cue(26), **invalid)])
        with self.assertRaises(ValueError):
            self.commands(cues + [cue(500)])
        passes = self.commands(cues)
        next(passes)
        self.path.unlink()
        with self.assertRaises(FileNotFoundError):
            next(passes)

    def test_failed_pass_or_pause_while_draining_reaps_the_player(self):
        spawn = subprocess.Popen
        children = []

        def capture(args, **kwargs):
            if args[0] == "ffplay":
                args = [sys.executable, "-c", "import time; time.sleep(20)"]
            proc = spawn(args, **kwargs)
            children.append(proc)
            return proc

        with patch.object(subprocess, "Popen", side_effect=capture):
            ok = [sys.executable, "-c", "pass"]
            fail = [sys.executable, "-c", "raise SystemExit(1)"]
            self.assertEqual(studio_audio.stream([ok, fail, ok], lambda: False), "error")
            self.assertEqual([c.returncode for c in children[1:]], [0, 1])
            self.assertTrue(children[0].returncode)
            children.clear()
            self.assertIsNone(studio_audio.stream([ok], lambda: children[0].stdin.closed))
            self.assertTrue(children[0].returncode)
            self.assertEqual(children[1].returncode, 0)

    def test_pause_reaps_player_and_decoder_and_discards_remaining_passes(self):
        self.recording([100])
        session = self.root/"session"
        session.mkdir()
        request = session/"monitor.json"
        request.write_text(json.dumps(dict(serial=1, cues=[cue(i) for i in range(50)])))
        children = []
        spawn = subprocess.Popen
        finished = threading.Event()
        stream = studio_audio.stream
        results = []

        def stall(args, **kwargs):
            child = spawn([sys.executable, "-c", "import time; time.sleep(20)"], **kwargs)
            children.append(child)
            if args[0] == "ffmpeg":
                request.write_text(json.dumps(dict(serial=2, cues=[])))
            return child

        def observe(*args):
            results.append(stream(*args))
            finished.set()
            return results[-1]

        with patch.object(subprocess, "Popen", side_effect=stall), \
                patch.object(studio_audio, "stream", side_effect=observe), \
                studio_audio.monitor(session, self.root, None, self.assets, []):
            self.assertTrue(finished.wait(5))
        self.assertEqual(results, [None])
        self.assertEqual(len(children), 2)
        self.assertTrue(all(child.returncode for child in children))
        self.assertFalse((session/"monitor-result").exists())
        self.assertFalse(any(path.is_dir() for path in session.iterdir()))
