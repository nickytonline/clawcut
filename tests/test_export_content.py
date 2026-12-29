import array
import base64
from contextlib import chdir
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from backend.animation import extract_clip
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


class DelayedAudioTest(TestCase):
    @classmethod
    def setUpClass(cls):
        temp = TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name).resolve()
        (cls.root / "media").mkdir()
        cls.source = "media/late.mov"
        # The first second has no audio packets. The next two have distinct tones.
        ff("-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=3",
           "-itsoffset", 1, "-f", "lavfi", "-i",
           "aevalsrc='0.12*sin(2*PI*if(lt(t,1),440,880)*t)':s=48000:d=2",
           "-c:v", "libx264", "-c:a", "pcm_s16le", cls.root / cls.source)
        cls.clip = dict(track="video", kind="video", path=cls.source, audio=True,
                        start=0, offset=30, frames=60, layout="fit", fade=False)

    def assert_tones(self, raw, expected, rate=48000):
        samples = array.array("h", raw)
        for second, hz in enumerate(expected):
            # Count rising zero crossings in the middle half-second, away from AAC edges.
            start = second * rate + rate // 4
            window = samples[start:start + rate // 2]
            self.assertEqual(len(window), rate // 2)
            if hz == 0:
                self.assertFalse(any(window))
            else:
                crossings = sum(a < 0 <= b for a, b in zip(window, window[1:]))
                self.assertAlmostEqual(crossings * 2, hz, delta=4)

    def test_trim_preserves_both_tones_in_export(self):
        plan = dict(width=320, height=180, duration=60, clips=[self.clip])
        for fps in (30, 60):
            with self.subTest(fps=fps):
                report = process(self.root, dict(op="export", plan=plan, project=dict(markers=[]),
                                                 options=dict(fps=fps, formats=[], source="audio")))
                video = self.root / "exports" / report["version"] / "video.mp4"
                self.assert_tones(ff("-i", video, "-vn", "-ac", 1, "-f", "s16le", "-"), [440, 880])

    def test_extraction_preserves_the_silent_lead_in(self):
        process(self.root, dict(op="extract_audio", path=self.source, stream=0, id="track"))
        audio = self.root / "media/track.wav"
        self.assert_tones(ff("-i", audio, "-ac", 1, "-f", "s16le", "-"), [0, 440, 880])

    def test_review_measures_only_interior_pauses_in_clip_frames(self):
        path = "media/pauses.wav"
        ff("-f", "lavfi", "-i", "sine=sample_rate=48000:duration=5",
           "-af", "asetnsamples=n=1600,volume=0:enable='between(n,60,89)+between(n,100,108)+gte(n,120)'",
           self.root / path)
        review = process(self.root, dict(op="review-pauses", path=path, offset=30, frames=120))
        self.assertEqual(review, dict(ranges=[dict(start=33, end=57)]))
        edges = process(self.root, dict(op="review-pauses", path=path, offset=60, frames=90,
                                        includeEdges=True))
        self.assertEqual(edges, dict(ranges=[dict(start=0, end=27), dict(start=63, end=90)]))
        quiet = process(self.root, dict(op="review-pauses", path=path, offset=60, frames=30,
                                        includeEdges=True))
        self.assertEqual(quiet, dict(reason="silent"))

    def test_analysis_counts_the_delay_as_silence(self):
        result = process(self.root, dict(op="edge-silence", path=self.source, offset=0, frames=90))
        self.assertEqual(result, dict(leading=30, trailing=0))

    def test_waveform_and_scrubbing_follow_source_time(self):
        peaks = process(self.root, dict(op="prepare", path=self.source))["peaks"]
        self.assertFalse(any(peaks[:150]))
        self.assertGreater(max(peaks[250:]), 0)
        block = process(self.root, dict(op="scrub-audio", path=self.source, block=0))
        self.assert_tones(base64.b64decode(block), [0, 440, 880], rate=12000)

    def test_clip_edit_preserves_both_tones(self):
        with TemporaryDirectory() as scratch, chdir(scratch):
            extract_clip((160, 90), self.root / self.source, self.clip)
            stereo = array.array("h", Path("sound.raw").read_bytes())
            self.assert_tones(stereo[::2], [440, 880])
