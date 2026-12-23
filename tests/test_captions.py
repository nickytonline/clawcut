import json
import wave
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from backend import captions
from backend.media import process


class CaptionTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.plan = dict(fps=30, duration=90, width=320, height=180, clips=[
            dict(track="video", card="Title", start=0, frames=90, offset=0,
                 layout="fit", fade=False),
        ])
        self.options = dict(source="audio", formats=["srt", "vtt", "txt"])
        self.job = dict(op="export", options=self.options, plan=self.plan, project=dict(markers=[]))

    def test_cached_dialogue_skips_whisper_for_all_formats(self):
        (self.root / "media").mkdir()
        with wave.open(str(self.root / "media" / "voice.wav"), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes(bytes(96000))
        self.plan["clips"].append(dict(track="voice", kind="audio", path="media/voice.wav", audio=True,
                                       start=0, offset=0, frames=90, layout="fit"))
        self.job["speech"] = [dict(words=[dict(start=0.2, end=0.7, word=" Done")])]
        with (patch("backend.captions.local_engine") as prepare,
              patch("backend.captions.transcribe") as transcribe):
            result = process(self.root, self.job)
            prepare.assert_not_called()
            transcribe.assert_not_called()
        folder = self.root / "exports" / result["version"]
        self.assertIn("00:00:00,200 --> 00:00:00,700", (folder / "video.srt").read_text())
        self.assertIn("00:00:00.200 --> 00:00:00.700", (folder / "video.vtt").read_text())
        self.assertEqual((folder / "video.txt").read_text(), "Done\n")

    def test_boundary_words_have_one_owner_and_source_timestamps(self):
        segments = [dict(words=[dict(start=0.7, end=1.3, word=" boundary")])]
        self.assertEqual(list(captions.timed_words(segments, 119000, 0, 120000)), [])
        self.assertEqual(list(captions.timed_words(segments, 119000, 120000, 240000)),
                         [dict(start=119700, end=120300, text=" boundary")])

    def test_one_local_pass_for_all_requested_files(self):
        video = self.root / "video.mp4"
        video.touch()
        model = self.root / "base.pt"

        def whisper(args, **kwargs):
            self.assertEqual(args[1], str(video))
            self.assertEqual(args[args.index("--model")+1], str(model))
            tmp = Path(args[args.index("--output_dir")+1])
            result = dict(segments=[
                dict(words=[dict(start=0.1, end=0.4, word=" Hello"),
                            dict(start=0.4, end=1, word=" world!"),
                            dict(start=2.1, end=3.5, word=" Café <A> & B")]),
            ])
            (tmp / "video.json").write_text(json.dumps(result))

        with patch("backend.captions.subprocess.run", side_effect=whisper) as run:
            captions.write_files(video, self.job, ("whisper", model))
            run.assert_called_once()
        self.assertEqual(sorted(p.suffix for p in self.root.iterdir()), [".mp4", ".srt", ".txt", ".vtt"])
        self.assertEqual((self.root / "video.srt").read_text(),
                         "1\n00:00:00,100 --> 00:00:01,000\nHello world!\n\n"
                         "2\n00:00:02,100 --> 00:00:03,000\nCafé <A> & B\n\n")
        self.assertEqual((self.root / "video.vtt").read_text(),
                         "WEBVTT\n\n00:00:00.100 --> 00:00:01.000\nHello world!\n\n"
                         "00:00:02.100 --> 00:00:03.000\nCafé &lt;A&gt; &amp; B\n\n")
        self.assertEqual((self.root / "video.txt").read_text(), "Hello world!\nCafé <A> & B\n")

    def test_only_selected_files_and_in_range_phrases(self):
        self.options.update(source="markers", formats=["vtt"])
        self.job["project"]["markers"] = [
            dict(at=60, kind="phrase", text="Second"),
            dict(at=1, kind="beat", text="Private"),
            dict(at=30, kind="phrase", text="First"),
            dict(at=30, kind="phrase", text="line\n\nbreak"),
            dict(at=90, kind="phrase", text="Outside"),
        ]
        with patch("backend.captions.transcribe") as transcribe:
            report = process(self.root, self.job)
            transcribe.assert_not_called()
        dest = self.root / "exports" / report["version"]
        self.assertEqual(sorted(p.name for p in dest.iterdir()),
                         ["beat-0.jpg", "report.json", "video.mp4", "video.vtt"])
        self.assertEqual((dest / "video.vtt").read_text(),
                         "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nFirst line break\n\n"
                         "00:00:02.000 --> 00:00:03.000\nSecond\n\n")
        self.assertEqual(captions.timestamp(3723004, ","), "01:02:03,004")

    def test_empty_result_keeps_mp4_and_reports_missing_files(self):
        with (patch("backend.captions.prepare", return_value=("whisper", "model")),
              patch("backend.captions.transcribe", return_value=[])):
            report = process(self.root, self.job)
        self.assertIn("No speech", report["captionError"])
        self.assertNotIn("sidecars", report)
        dest = self.root / "exports" / report["version"]
        self.assertEqual(sorted(p.name for p in dest.iterdir()), ["report.json", "video.mp4"])

    def test_rejects_invalid_requests_or_missing_tools_before_render(self):
        with patch("backend.media.render") as render:
            with self.assertRaisesRegex(ValueError, "unmute"):
                process(self.root, self.job)
            self.plan["clips"][0]["audio"] = True
            with patch("backend.captions.shutil.which", return_value=None):
                with self.assertRaisesRegex(ValueError, "Whisper"):
                    process(self.root, self.job)
            self.options["formats"] = ["../txt"]
            with self.assertRaisesRegex(ValueError, "Invalid caption"):
                process(self.root, self.job)
            render.assert_not_called()
