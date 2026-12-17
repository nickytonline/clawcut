from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from backend.media import process, ff, probe


class MediaTest(TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name).resolve()
        (self.root/"media").mkdir()

    def test_render(self):
        ff("-f", "lavfi", "-i", "testsrc2=s=240x120:r=30:d=1",
           "-f", "lavfi", "-i", "sine=duration=1", self.root/"media/demo.mp4")
        ff("-f", "lavfi", "-i", "sine=duration=1", self.root/"media/voice.wav")
        video = process(self.root, dict(op="prepare", path="media/demo.mp4"))
        self.assertEqual(video["frames"], 30)
        self.assertTrue(video["peaks"])
        clip = dict(track="video", kind="video", path="media/demo.mp4", audio=True,
                    start=0, offset=6, frames=18, layout="fit", fade=False)
        card = dict(track="video", card="Title", start=18, offset=0, frames=12, layout="fit", fade=True)
        voice = dict(clip, track="voice", path="media/voice.wav", start=4)
        plan = dict(width=640, height=360, duration=30, clips=[clip, card, voice, dict(voice,track="music")])
        name = process(self.root,dict(op="preview", plan=plan))
        self.assertEqual(probe(self.root/".clawcut/tmp"/name)["frames"],30)
        for i in (1,2):
            report = process(self.root,dict(op="export", plan=plan, project=dict(markers=[dict(kind="beat",at=8)])))
            self.assertEqual(report["version"],f"v{i:03}")
            self.assertTrue((self.root/"exports"/report["version"]/"beat-0.jpg").is_file())
            self.assertIn("LUFS",report["checks"][3])

    def test_escape(self):
        (self.root/"media/link.mp4").symlink_to(__file__)
        for path in ["../secret", "media/link.mp4", "https://example.org/a.mp4"]:
            with self.assertRaises(ValueError):
                process(self.root, dict(op="prepare", path=path))
