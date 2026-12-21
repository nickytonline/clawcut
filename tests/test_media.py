from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from backend.media import process, ff, probe, run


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
        colors = run("ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                     "stream=color_space,color_transfer,color_primaries", "-of", "csv=p=0",
                     self.root/".clawcut/tmp"/name)
        self.assertEqual(colors.strip(), b"bt709,bt709,bt709")
        for i in (1,2):
            report = process(self.root,dict(op="export", plan=plan, project=dict(markers=[dict(kind="beat",at=8)])))
            self.assertEqual(report["version"],f"v{i:03}")
            self.assertTrue((self.root/"exports"/report["version"]/"beat-0.jpg").is_file())
            self.assertIn("BT.709", report["checks"])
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

    def test_opening_compare_and_render_keep_audio_and_timing(self):
        from base64 import b64decode
        from io import BytesIO
        from PIL import Image, ImageChops, ImageStat
        import subprocess
        ff("-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2",
           "-f", "lavfi", "-i", "sine=duration=2", self.root/"media/take.mp4")
        c = dict(track="video", kind="video", path="media/take.mp4", audio=True,
                 start=0, offset=5, frames=40, layout="fit", fade=False)
        pairs = process(self.root, dict(op="compare-opening", clip=c, frames=3, portrait=False))
        self.assertEqual(len(pairs), 30)
        def half(index, side):
            image = Image.open(BytesIO(b64decode(pairs[index])))
            return image.crop((side*512, 0, (side+1)*512, 288))
        # JPEG chroma subsampling blends a few pixels along the shared edge.
        def difference(before, after):
            diff = ImageChops.difference(half(before, 0), half(after, 1))
            return max(ImageStat.Stat(diff).mean)
        self.assertGreater(difference(0, 0), 5)
        for i in range(30):
            self.assertLess(difference(max(3, i), i), 1)
        self.assertFalse(list((self.root/".clawcut/tmp").iterdir()))
        def preview(clip):
            plan = dict(width=640, height=360, duration=40, clips=[clip])
            file = self.root/".clawcut/tmp"/process(self.root,dict(op="preview",plan=plan))
            self.assertEqual(probe(file)["frames"],40)
            return subprocess.check_output(["ffmpeg","-v","error","-i",str(file),"-vn","-f","s16le","-"])
        self.assertEqual(preview(c),preview(dict(c,openingHold=3)))
        with self.assertRaises(ValueError):
            process(self.root, dict(op="compare-opening", clip=c, frames=31, portrait=False))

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

    def test_picture_comparison_pages_through_still_layout_changes(self):
        import base64
        from io import BytesIO
        from PIL import Image
        path = self.root/"media/tall.png"
        image = Image.new("RGB", (1920, 1200), "red")
        image.paste("white", (0, 0, 1920, 60))
        image.save(path)
        c = dict(track="video", kind="image", path="media/tall.png", audio=False,
                 start=0, offset=0, frames=32, layout="fill", fade=False)
        after = dict(c, layout="fit")
        pairs = process(self.root, dict(op="compare-clip", clip=c, after=after,
                                        portrait=False, start=30))
        self.assertEqual(len(pairs), 2)
        with Image.open(BytesIO(base64.b64decode(pairs[0]))) as pair:
            self.assertLess(pair.getpixel((200, 1))[1], 50)
            self.assertGreater(pair.getpixel((712, 1))[1], 200)
