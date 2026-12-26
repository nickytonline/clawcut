"""Run separately from parallel test discovery so FFmpeg has the runner to itself."""
import array
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
from unittest import TestCase
from unittest.mock import patch

from backend.media import ff, process, run


class LargeExport(TestCase):
    def test_small(self):
        self.export(320, 180)

    def test_1080p(self):
        self.export(1920, 1080)

    def export(self, width, height):
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "media").mkdir()
            # Each late cut needs a seeked picture and audio decoded from the start.
            # Reusing one recording still opens independent inputs for every cut.
            ff("-f", "lavfi", "-i", f"testsrc2=s={width}x{height}:r=30:d=16",
               "-f", "lavfi", "-i", "sine=r=48000:d=16",
               "-c:v", "libx264", "-preset", "ultrafast", "-g", 30, "-bf", 0,
               "-c:a", "aac", root / "media/demo.mp4")
            clips = [dict(track="video", kind="video", path="media/demo.mp4", audio=True,
                          start=i * 15, offset=360 + i % 90, frames=15, layout="fit", fade=False)
                     for i in range(498)]
            plan = dict(width=width, height=height, duration=7470, clips=clips)
            self.check_export(root, plan, seeks=498)

    def test_audio(self):
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "media").mkdir()
            # Six frames contain a whole number of cycles. Two copies overlap
            # in phase, so a doubled amplitude distinguishes a mix from a cut.
            ff("-f", "lavfi", "-i", "sine=f=600:r=48000:d=1", root / "media/tone.wav")
            for spacing in (15, 3):
                with self.subTest(spacing=spacing):
                    clips = [dict(track="clipAudio", kind="audio", path="media/tone.wav",
                                  audio=True, start=i * spacing, offset=0, frames=6,
                                  layout="fit", fade=False) for i in range(498)]
                    plan = dict(width=160, height=90, duration=clips[-1]["start"] + 6,
                                clips=list(reversed(clips)))
                    movie = self.check_export(root, plan, seeks=0)
                    samples = array.array("h", ff("-i", movie, "-vn", "-ac", 1, "-ar", 48000,
                                                   "-f", "s16le", "-"))

                    def peak(frame):
                        return max(samples[1600 * frame:1600 * (frame + 1)])

                    single = peak(1)
                    self.assertGreater(single, 1000)
                    self.assertAlmostEqual(peak(plan["duration"] - 2), single, delta=single * 0.2)
                    for i in range(1, 498):
                        start = i * spacing
                        if spacing == 15:
                            self.assertLess(peak(start - 4), 100)
                            self.assertAlmostEqual(peak(start + 2), single, delta=single * 0.2)
                        else:
                            self.assertAlmostEqual(peak(start + 1), 2 * single, delta=single * 0.3)

    def check_export(self, root, plan, seeks):
        width, height, frames = plan["width"], plan["height"], plan["duration"]
        job = dict(op="export", plan=plan, project=dict(markers=[]),
                   options=dict(fps=30, formats=[], source="audio"))

        inputs, seek_counts = [], []
        launch = subprocess.Popen.__init__

        def record_inputs(child, args, *rest, **kwargs):
            if args[0] == "ffmpeg":
                inputs.append(args.count("-i"))
                seek_counts.append(args.count("-ss"))
            launch(child, args, *rest, **kwargs)

        start = monotonic()
        with patch.dict(os.environ, CLAWCUT_VIDEO_ENCODER="software"), \
                patch.object(subprocess.Popen, "__init__", record_inputs):
            report = process(root, job)
        print(f"{width}x{height}: {monotonic()-start:.1f}s, {sum(seek_counts)} seeks, "
              f"at most {max(inputs)} inputs per process", flush=True)
        self.assertEqual(sum(seek_counts), seeks)
        self.assertLessEqual(max(inputs), 25)
        self.assertEqual(report["checks"][0], f"{frames} frames at 30 fps · {width} × {height}")
        output = root / "exports" / report["version"]
        duration = run("ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                       "stream=duration", "-of", "csv=p=0", output / "video.mp4")
        self.assertAlmostEqual(float(duration), frames / 30, delta=1024 / 48000)
        self.assertIn("LUFS", report["checks"][3])
        self.assertEqual({p.name for p in output.iterdir()}, {"video.mp4", "report.json"})
        self.assertEqual(list((root / ".clawcut/tmp").iterdir()), [])
        return output / "video.mp4"
