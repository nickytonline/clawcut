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

    def test_media_upload(self):
        def inspect(name):
            return process(self.root, dict(op="inspect-media", path="media/" + name))

        media = self.root / "media"
        ff("-f", "lavfi", "-i", "testsrc2=s=240x120:r=30:d=1",
           "-f", "lavfi", "-i", "sine=duration=1", media / "demo.mp4")
        video = inspect("demo.mp4")
        self.assertEqual((video["kind"], video["frames"]), ("video", 30))
        self.assertTrue(video["peaks"])
        self.assertTrue((self.root / ".clawcut/demo.jpg").is_file())
        (media / "demo.mp4").rename(media / "wrong.wav")
        with self.assertRaises(ValueError):
            inspect("wrong.wav")
        ff("-f", "lavfi", "-i", "sine=duration=1", media / "good.wav")
        self.assertEqual(inspect("good.wav")["kind"], "audio")
        ff("-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono:d=301", media / "long.wav")
        with self.assertRaisesRegex(ValueError, "duration"):
            inspect("long.wav")

    def test_escape(self):
        (self.root/"media/link.mp4").symlink_to(__file__)
        for path in ["../secret", "media/link.mp4", "https://example.org/a.mp4"]:
            with self.assertRaises(ValueError):
                process(self.root, dict(op="prepare", path=path))

    def test_local_stills_use_the_decoded_format_through_export(self):
        from PIL import Image
        clips = []
        for kind, name in [("JPEG", "photo.jpeg"), ("JPEG", "renamed.png"),
                           ("PNG", "graphic.png"), ("WEBP", "art.webp")]:
            path = self.root / "media" / name
            Image.new("RGB", (640, 640), "teal").save(path, kind, optimize=True)
            relative = "media/" + name
            meta = process(self.root, dict(op="prepare", path=relative))
            self.assertEqual((meta["kind"], meta["frames"], meta["audio"]), ("image", 150, False))
            self.assertEqual((meta["width"], meta["height"]), (640, 640))
            self.assertTrue((self.root / ".clawcut" / (path.stem + ".jpg")).is_file())
            clips.append(dict(track="video", kind="image", path=relative, audio=False,
                              start=len(clips)*6, offset=0, frames=6, layout="fit", fade=False))
        plan = dict(width=640, height=360, duration=24, clips=clips)
        preview = process(self.root, dict(op="preview", plan=plan))
        self.assertEqual(probe(self.root / ".clawcut/tmp" / preview)["frames"], 24)
        report = process(self.root, dict(op="export", plan=plan, project=dict(markers=[])))
        self.assertEqual(report["checks"][0], "24 frames · 640 × 360")

    def test_local_image_rejects_invalid_bytes(self):
        (self.root / "media/fake.jpg").write_bytes(b"not an image")
        with self.assertRaisesRegex(ValueError, "Could not decode this image"):
            process(self.root, dict(op="prepare", path="media/fake.jpg"))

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
