from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from PIL import Image
from backend.media import process, ff
from backend.vision import summarize


class InspectionTest(TestCase):
    def test_matching_words_stay_local_and_motion_bounds_include_both_positions(self):
        picture = Image.new("RGB", (1280, 720), (24, 22, 47))
        detections = [
            [("secret", (90, 170, 460, 340)), ("private", (80, 390, 610, 510))],
            [("secret", (90, 180, 460, 350)), ("private", (80, 390, 610, 510))],
        ]
        with patch("backend.vision.shutil.which", return_value="/usr/bin/tesseract"), \
             patch("backend.vision.words", side_effect=detections):
            data = summarize([(0, picture), (8, picture)], "Hide secret", "private.mp4")
        self.assertNotIn("secret", str(data))
        self.assertNotIn("private", str(data))
        first, second = data["regions"]
        self.assertTrue(first["requestMatch"])
        self.assertTrue(second["filenameMatch"])
        self.assertEqual(first["box"], [85, 165, 465, 355])
        self.assertEqual(first["background"], [24, 22, 47])
        self.assertEqual(data["motion"], [0]*6)

    def test_trimmed_portrait_and_no_ocr(self):
        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root/"media").mkdir()
            ff("-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=1",
               "-vf", "drawbox=color=blue:t=fill:enable='gte(n,15)'", root/"media/test.mp4")
            clip = dict(kind="video", path="media/test.mp4", frames=10,
                        offset=15, layout="fill", fade=False)
            job = dict(op="inspect-clip", clip=clip, portrait=True, question="", filename="")
            with patch("backend.vision.shutil.which", return_value=None):
                data = process(root, job)
            self.assertFalse(data["ocr"])
            self.assertEqual(data["regions"], [])
            self.assertEqual((data["width"],data["height"]), (720,1280))
            self.assertEqual(data["samples"], [0,2,5,7,8,9])
            self.assertTrue(all(c[2] > 240 and c[0] < 10 for c in data["colors"]))
            self.assertLess(max(data["motion"]), 5)
            clip["frames"] = 301
            with self.assertRaises(ValueError):
                process(root, job)
            clip.update(frames=1, path="../private.mp4")
            with self.assertRaises(ValueError):
                process(root, job)
