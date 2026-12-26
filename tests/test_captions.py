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

    def write_voice(self, pcm):
        (self.root / "media").mkdir()
        with wave.open(str(self.root / "media" / "voice.wav"), "wb") as wav:
            wav.setparams((1, 2, 16000, 0, "NONE", ""))
            wav.writeframes(pcm)

    def test_cached_dialogue_skips_whisper_for_all_formats(self):
        self.write_voice(bytes(96000))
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
        self.assertEqual((folder / "video.txt").read_bytes(), b"Done\n")

    def transcribe_window(self, at, frames, segments):
        job = dict(op="transcribe", path="media/voice.wav", at=at, frames=frames)
        with (patch("backend.media.os.nice", create=True),
              patch("backend.captions.local_engine", return_value=("whisper", "model")),
              patch("backend.captions.recognize", return_value=segments) as recognize):
            return process(self.root, job), recognize

    def test_digital_silence_completes_without_recognition(self):
        self.write_voice(bytes(5 * 16000 * 2))
        words, recognize = self.transcribe_window(0, 150, [dict(start=0, end=1, text=" You")])
        recognize.assert_not_called()
        self.assertEqual(words, [])

    def test_quiet_sample_in_trailing_overlap_still_runs_recognition(self):
        # The only nonzero sample is in the last second, beyond the requested window.
        self.write_voice(bytes(5 * 16000 * 2 - 2) + b"\x01\x00")
        words, recognize = self.transcribe_window(0, 120, [dict(start=-1, end=0.2, text=" Hi")])
        recognize.assert_called_once()
        self.assertEqual(words, [dict(start=0, end=200, text=" Hi")])

    def test_partial_tail_clips_before_assigning_words_to_window(self):
        self.write_voice(b"\x01\x00" * 40000)  # 2.5s of audio in a longer source
        segments = [dict(words=[dict(start=1.2, end=10, word=" tail"),
                                dict(start=1.5, end=1.8, word=" outside")])]
        # Request 2–3s. The extracted audio starts at 1s with overlap.
        words, recognize = self.transcribe_window(60, 30, segments)
        recognize.assert_called_once()
        self.assertEqual(words, [dict(start=2200, end=2500, text=" tail")])

    def test_boundary_words_have_one_owner_and_source_timestamps(self):
        segments = [dict(words=[dict(start=0.7, end=1.3, word=" boundary")])]
        self.assertEqual(list(captions.timed_words(segments, 119000, 0, 120000, duration_ms=2000)), [])
        self.assertEqual(list(captions.timed_words(segments, 119000, 120000, 240000, duration_ms=2000)),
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

    def test_publishes_a_complete_version_or_nothing(self):
        self.options.update(source="markers", formats=[])
        exports = self.root / "exports"
        (exports / "v001").mkdir(parents=True, exist_ok=True)
        (exports / "v001/video.mp4").write_text("previous")
        rename = Path.rename

        def interrupted(path, target):
            # Everything must be in place before the version becomes visible.
            if Path(target).parent == exports:
                self.assertEqual(sorted(p.name for p in path.iterdir()), ["report.json", "video.mp4"])
                raise KeyboardInterrupt
            return rename(path, target)

        with patch.object(Path, "rename", interrupted), self.assertRaises(KeyboardInterrupt):
            process(self.root, self.job)
        self.assertEqual([p.name for p in exports.iterdir()], ["v001"])
        self.assertEqual(process(self.root, self.job)["version"], "v002")
        self.assertEqual((exports / "v001/video.mp4").read_text(), "previous")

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
