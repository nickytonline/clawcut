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

    def test_remote_still_image(self):
        from base64 import b64encode, b64decode
        from io import BytesIO
        from PIL import Image
        for kind, extension in [("PNG", "png"), ("JPEG", "jpg"), ("WEBP", "webp")]:
            raw = BytesIO()
            Image.new("RGB", (384, 384)).save(raw, kind)
            result = process(self.root, dict(op="inspect-image",
                                             data=b64encode(raw.getvalue()).decode("ascii")))
            self.assertEqual(result["extension"], extension)
            self.assertEqual((result["width"], result["height"]), (384, 384))
            with Image.open(BytesIO(b64decode(result["thumbnail"]))) as thumb:
                self.assertEqual(thumb.size, (180, 180))
        self.assertFalse(list((self.root / "media").iterdir()))
        invalid = process(self.root, dict(op="inspect-image", data=b64encode(b"<html>").decode("ascii")))
        self.assertEqual(invalid, {"error": "invalid_image"})

    def test_missing_pillow_is_a_setup_error(self):
        from unittest.mock import patch
        with patch.dict("sys.modules", {"PIL": None}):
            result = process(self.root, dict(op="inspect-image", data="eHl6"))
        self.assertEqual(result, {"error": "missing_pillow"})
