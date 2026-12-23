import array
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from backend.media import ff, process


class ExportContentTest(TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        media = root / "media"
        media.mkdir()
        # Trim off the gray lead-in. The cut starts dark and turns bright at frame 15.
        ff("-f", "lavfi", "-i",
           "nullsrc=s=160x90:r=30:d=1.5,geq=lum='if(lt(N,15),110,if(lt(N,30),35,220))':cb=128:cr=128",
           media / "demo.mp4")
        ff("-f", "lavfi", "-i", "sine=frequency=440:duration=0.4", media / "tone.wav")
        clip = dict(track="video", kind="video", path="media/demo.mp4", audio=False,
                    start=0, offset=15, frames=30, layout="fit", fade=False)
        voice = dict(clip, track="voice", kind="audio", path="media/tone.wav",
                     audio=True, offset=0, frames=12)
        music = dict(voice, track="music", start=15)
        plan = dict(width=320, height=180, clips=[clip, voice, music], duration=30)
        project = dict(markers=[dict(kind="beat", at=20)])
        report = process(root, dict(op="export", plan=plan, project=project))
        cls.dest = root / "exports" / report["version"]

    def brightness(self, name):
        return ff("-i", self.dest / name, "-frames:v", 1, "-vf", "scale=1:1",
                  "-pix_fmt", "gray", "-f", "rawvideo", "-")[0]

    def test_export_starts_at_trimmed_picture(self):
        self.assertLess(self.brightness("video.mp4"), 60)

    def test_story_beat_shows_the_picture_after_the_cut_changes(self):
        self.assertGreater(self.brightness("beat-0.jpg"), 180)

    def test_voice_and_music_are_audible_in_their_own_windows(self):
        samples = array.array("h", ff("-i", self.dest / "video.mp4", "-vn",
                                     "-ar", 48000, "-ac", 1, "-f", "s16le", "-"))
        for track, start in [("voice", 0), ("music", 24000)]:
            with self.subTest(track=track):
                self.assertGreater(max(samples[start+2400:start+14400]), 100)
