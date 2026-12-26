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

    def test_title_style_and_fades(self):
        from backend.media import card, picture
        from PIL import Image
        import base64
        from io import BytesIO
        style = dict(family="System", weight="Semibold", size=84, subtitleSize=36,
                     italic=True, color="#ff0000", subtitleColor="#00ff00", background="#000000")
        for portrait in (False, True):
            job = dict(op="preview-card", portrait=portrait, text="Title", subtitle="Another line",
                       cardStyle=style)
            preview = Image.open(BytesIO(base64.b64decode(process(self.root, job))))
            size = (1080, 1920) if portrait else (1920, 1080)
            full = BytesIO()
            card(full, job["text"], *size, style, job["subtitle"])
            image = Image.open(full)
            self.assertEqual(preview.tobytes(), image.resize(preview.size, Image.Resampling.LANCZOS).tobytes())
            title, subtitle, _ = image.split()
            self.assertLess(title.getbbox()[3], subtitle.getbbox()[1])
        for fade in (False, True, "in", "out"):
            clip = dict(layout="fit", offset=0, frames=126, fade=fade,
                        cardTiming=dict(fadeFrames=14, leadFrames=12, tailFrames=8))
            filters = picture(clip, 1080, 1920)
            self.assertEqual("fade=in:s=12:n=14" in filters, fade in (True, "in"))
            self.assertEqual("fade=out:s=104:n=14" in filters, fade in (True, "out"))

    def test_resolution_checks_consider_placement_and_ignore_nonvisual_tracks(self):
        from unittest.mock import patch
        from backend.media import upscaled_sources
        (self.root / "media/demo.mp4").touch()
        clip = dict(track="video", asset="demo", path="media/demo.mp4", layout="fit")
        plan = dict(width=2160, height=3840, clips=[
            dict(track="video", card="Title"), dict(track="voice"), clip, dict(clip, layout="inset")])
        with patch("backend.media.probe", return_value=dict(width=3840, height=2160)) as probe_file:
            self.assertEqual(upscaled_sources(self.root, plan), [])
            probe_file.assert_called_once()
            plan["clips"].extend([dict(clip, layout="fill")] * 2)
            self.assertEqual(upscaled_sources(self.root, plan),
                             [dict(asset="demo", width=3840, height=2160)])
        plan["clips"] = [dict(clip, layout="inset")]
        with patch("backend.media.probe", return_value=dict(width=1944, height=3456)):
            self.assertEqual(upscaled_sources(self.root, plan), [])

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
            report = process(self.root, dict(op="export", plan=plan, project=dict(markers=[dict(kind="beat",at=8)]),
                                             options=dict(fps=30, formats=[], source="audio")))
            self.assertEqual(report["checks"][0], "30 frames at 30 fps · 640 × 360")
            self.assertEqual(report["version"],f"v{i:03}")
            self.assertTrue((self.root/"exports"/report["version"]/"beat-0.jpg").is_file())
            self.assertIn("BT.709", report["checks"])
            self.assertIn("LUFS",report["checks"][3])

    def test_opening_hold_uses_the_comparison_picture_at_both_rates(self):
        ff("-f", "lavfi", "-i",
           "nullsrc=s=160x90:r=24:d=1,geq=lum='if(eq(N,0),16,235)':cb=128:cr=128",
           self.root/"media/flash.mp4")
        clip = dict(track="video", kind="video", path="media/flash.mp4", audio=False,
                    start=0, offset=0, frames=30, openingHold=1, layout="fit", fade=False)
        plan = dict(width=320, height=180, duration=30, clips=[clip])
        for fps in (30, 60):
            with self.subTest(fps=fps):
                options = dict(formats=[], source="audio", fps=fps)
                report = process(self.root, dict(op="export", plan=plan,
                                                 project=dict(markers=[]), options=options))
                movie = self.root/"exports"/report["version"]/"video.mp4"
                values = ff("-i", movie, "-vf", "scale=1:1", "-pix_fmt", "gray",
                            "-f", "rawvideo", "-")
                self.assertEqual(len(values), fps)
                self.assertGreater(min(values), 220)

    def test_60fps_export_preserves_source_frames_and_edit_timing(self):
        import json
        from backend.media import picture
        # Each 30 fps timeline frame contains two distinct source pictures.
        ff("-f", "lavfi", "-i", "nullsrc=s=160x90:r=60:d=1,geq=lum='if(mod(N,2),220,35)':cb=128:cr=128",
           "-f", "lavfi", "-i", "sine=duration=1", self.root/"media/demo.mp4")
        clip = dict(track="video", kind="video", path="media/demo.mp4", audio=True,
                    start=0, offset=6, frames=18, openingHold=2, layout="fit", fade=False)
        card = dict(track="video", card="Title", start=18, offset=0, frames=12, layout="fit", fade=True)
        self.assertIn("fade=in:s=0:n=12", picture(card, 640, 360, 60))
        plan = dict(width=640, height=360, duration=30, clips=[clip, card])
        options = dict(formats=[], source="audio", fps=60)
        job = dict(op="export", plan=plan, project=dict(markers=[dict(kind="beat", at=18)]), options=options)
        report = process(self.root, job)
        self.assertEqual(report["checks"][0], "60 frames at 60 fps · 640 × 360")
        movie = self.root/"exports"/report["version"]/"video.mp4"
        streams = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", movie))["streams"]
        self.assertEqual(streams[0]["avg_frame_rate"], "60/1")
        for stream in streams:
            self.assertAlmostEqual(float(stream["duration"]), 1, places=2)
        samples = ff("-i", movie, "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-")
        self.assertEqual(len(samples), 60)
        self.assertTrue(all(v < 80 for v in samples[:5]))
        self.assertTrue(all(v > 180 for v in samples[5:36:2]))
        self.assertTrue(all(v < 80 for v in samples[6:36:2]))
        for rate in (24, 120, "60", True):
            with self.assertRaisesRegex(ValueError, "Invalid export frame rate"):
                process(self.root, dict(job, options=dict(options, fps=rate)))

    def test_late_clips_seek_without_changing_pictures_or_sound(self):
        from unittest.mock import patch
        from backend import media
        # A screen recording with no new frames for eleven seconds before some
        # in-points. Reordered frames can make a seek land after that pause.
        for name, b_frames in (("plain", 0), ("reordered", 2)):
            ff("-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=30", "-f", "lavfi", "-i", "sine=r=44100:d=30",
               "-vf", "select='lt(mod(t,17),6)'", "-fps_mode", "vfr", "-c:v", "libx264", "-bf", b_frames,
               "-g", 60, self.root/f"media/{name}.mp4")
        placements = [(420, 0), (509, 3), (660, 0), (5, 0)]
        (self.root/".clawcut/tmp").mkdir(parents=True)

        def decoded(plan, fps):
            with TemporaryDirectory() as folder, patch.dict("os.environ", CLAWCUT_VIDEO_ENCODER="software"):
                movie = media.render(self.root, plan, Path(folder), False, fps)
                return run("ffmpeg", "-v", "error", "-i", movie, "-map", 0, "-f", "streamhash", "-")

        for name, seeks in (("plain", [13, 15, 21, 0]), ("reordered", [0, 0, 21, 0])):
            path = self.root/f"media/{name}.mp4"
            self.assertEqual([media.seek_input(path, offset)[1] for offset, _ in placements], seeks)
            clips = [dict(track="video", kind="video", path=f"media/{name}.mp4", audio=True, asset="a",
                          start=i * 12, offset=offset, frames=12, openingHold=hold, layout="fit", fade=False)
                     for i, (offset, hold) in enumerate(placements)]
            plan = dict(width=320, height=180, duration=48, clips=clips)
            job = dict(clip=dict(clips[2]), frames=3, portrait=False)
            for check in (lambda: decoded(plan, 30), lambda: decoded(plan, 60),
                          lambda: media.compare_opening(self.root, job)):
                with self.subTest(name=name):
                    seeked = check()
                    with patch.object(media, "seek_input", return_value=([], 0)):
                        self.assertTrue(seeked == check(), "Seeking changed the decoded output")

    def test_late_picture_start_decodes_from_the_beginning(self):
        from backend.media import seek_input
        ff("-f", "lavfi", "-i", "sine=d=16", "-itsoffset", 0.5, "-f", "lavfi", "-i",
           "testsrc2=s=160x90:r=30:d=15", "-map", "1:v", "-map", "0:a", self.root/"media/late.mkv")
        self.assertEqual(seek_input(self.root/"media/late.mkv", 420), ([], 0))

    def split_plan(self):
        """Every kind of picture and overlapping sound, with more clips than one pass in the tests."""
        picture = "testsrc2=s=160x90:r=30:d=16"
        ff("-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=r=44100:d=16", "-g", 30, self.root/"media/plain.mp4")
        # Audio stops early, and one full-range recording changes the range of the whole video.
        ff("-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=f=600:d=2", "-vf",
           "scale=out_range=pc,format=yuvj420p", "-color_range", "pc", self.root/"media/full.mp4")
        ff("-f", "lavfi", "-i", "testsrc2=s=90x160:r=60:d=2", "-frames:v", 1, self.root/"media/still.jpg")
        ff("-f", "lavfi", "-i", "sine=f=250:r=22050:d=4", self.root/"media/voice.wav")
        clips, start = [], 0
        for i, (name, offset, frames, extra) in enumerate([
                ("plain.mp4", 0, 5, {}), ("plain.mp4", 400, 1, {}), ("plain.mp4", 90, 8, dict(openingHold=3)),
                (None, 0, 6, dict(fade=True)), ("full.mp4", 420, 7, dict(layout="fill")),
                ("still.jpg", 0, 1, {}), ("plain.mp4", 33, 9, dict(audio=False, fade="out")),
                ("full.mp4", 20, 4, dict(layout="inset"))]):
            kind = dict(card="Title") if name is None else dict(kind="image" if name == "still.jpg" else "video",
                                                                path=f"media/{name}")
            clip = dict(track="video", start=start, offset=offset, frames=frames, layout="fit",
                        fade=False, audio=bool(name and name.endswith(".mp4")))
            clips.append({**clip, **kind, **extra})
            start += frames
        for track, at in (("voice", 2), ("voice", 20), ("music", 0), ("clipAudio", 10), ("voice", 30)):
            clips.append(dict(track=track, kind="audio", path="media/voice.wav", audio=True, start=at,
                              offset=at, frames=15, layout="fit", fade=False))
        return dict(width=320, height=180, duration=start + 10, clips=clips)

    def render_plan(self, plan, limit, fps=30, **patches):
        from unittest.mock import patch
        from backend import media
        with (TemporaryDirectory(dir=self.root) as folder, patch.dict("os.environ", CLAWCUT_VIDEO_ENCODER="software"),
              patch.multiple(media, CLIPS_PER_PASS=limit, **patches)):
            movie = media.render(self.root, plan, Path(folder), False, fps)
            self.assertEqual([f.name for f in Path(folder).iterdir() if f.suffix != ".png"], ["video.mp4"])
            return movie.read_bytes()

    def test_splitting_a_long_edit_does_not_change_the_file(self):
        plan = self.split_plan()
        for fps in (30, 60):
            for clips in (plan["clips"], plan["clips"][8:]):
                with self.subTest(fps=fps, clips=len(clips)):
                    edit = dict(plan, clips=clips)
                    whole = self.render_plan(edit, 100, fps)
                    self.assertTrue(whole == self.render_plan(edit, 2, fps), "Splitting changed the video")

    def test_long_edits_open_few_clips_per_process(self):
        from unittest.mock import patch
        import subprocess
        ff("-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=2", "-f", "lavfi", "-i", "sine=d=2", self.root/"media/demo.mp4")
        clips = [dict(track="video", kind="video", path="media/demo.mp4", audio=True, start=i, offset=i % 50,
                      frames=1, layout="fit", fade=False) for i in range(60)]
        opened, popen = [], subprocess.Popen.__init__
        def spy(self, args, *rest, **options):
            opened.append(list(args).count("-i"))
            popen(self, args, *rest, **options)
        with patch.object(subprocess.Popen, "__init__", spy):
            self.render_plan(dict(width=320, height=180, duration=60, clips=clips), 25)
        self.assertLessEqual(max(opened), 25)

    def test_sparse_and_overlapping_sounds_match_the_single_pass_export(self):
        ff("-f", "lavfi", "-i", "sine=f=725:r=44100:d=1", self.root/"media/tone.wav")
        # An overlap straddles the 25th input. The gaps must survive the premix,
        # including when the clips arrive in reverse timeline order.
        clips = [dict(track="clipAudio", kind="audio", path="media/tone.wav", audio=True,
                      offset=i % 12, start=10 * (i // 2) + i % 2, frames=3, layout="fit", fade=False)
                 for i in range(51)]
        plan = dict(width=160, height=90, duration=253, clips=clips[::-1])
        self.assertTrue(self.render_plan(plan, 100) == self.render_plan(plan, 25),
                        "Batching changed the timing or mix of the exported audio")

    def test_distant_sounds_do_not_write_hours_of_temporary_silence(self):
        from backend.media import mix_sounds
        sounds = [dict(start=i * 108000, end=i * 108000 + 30) for i in range(3)]
        self.assertEqual(mix_sounds(sounds, self.root), sounds)

    def test_a_failed_pass_restarts_the_whole_video_on_the_cpu(self):
        from unittest.mock import patch
        from backend import media
        plan = self.split_plan()
        expected, runs, fed = self.render_plan(plan, 2), [], media.ff_fed
        def busy(feeds, *args):
            runs.append(args[args.index("-c:v") + 1])
            if runs[-1] != "libx264":
                # The hardware encoder stops after it has already taken one pass.
                args = [*args]
                args[args.index("-c:v"):args.index("-pix_fmt", args.index("-c:v"))] = ["-c:v", "libx264"]
                feeds = [feeds[0], ["-i", self.root/"media/missing.mp4"]]
            fed(feeds, *args)
        with patch("backend.encoding.hardware_available", return_value=True):
            self.assertTrue(self.render_plan(plan, 2, ff_fed=busy) == expected, "The retry changed the video")
        self.assertEqual(runs, ["h264_videotoolbox", "libx264"])

    def test_a_split_render_reports_errors_and_stops_its_encoder(self):
        import subprocess
        from backend import media
        started, killed, popen = [], [], subprocess.Popen
        class Spy(popen):
            def __init__(self, *args, **options):
                super().__init__(*args, **options)
                started.append(self)
            def kill(self):
                if self.poll() is None:
                    killed.append(self.pid)
                super().kill()
        plan = self.split_plan()
        (self.root/"media/broken.mp4").write_bytes(b"not a movie")
        broken = dict(plan["clips"][0], path="media/broken.mp4", audio=False)
        media.subprocess.Popen = Spy
        self.addCleanup(setattr, media.subprocess, "Popen", popen)
        with self.assertRaisesRegex(ValueError, "broken.mp4"):
            media.ff_fed([["-i", self.root/"media/broken.mp4", "-f", "rawvideo", "pipe:1"]],
                         "-f", "rawvideo", "-video_size", "16x16", "-i", "pipe:0", self.root/"out.mp4")
        with self.assertRaises(ValueError):
            self.render_plan(dict(plan, clips=[*plan["clips"][:8], broken]), 2)
        self.assertTrue(started)
        self.assertTrue(all(process.returncode is not None for process in started))
        self.assertEqual(killed, [], "A failed input should let the encoder close its files on EOF")

    def test_one_frame_cards_keep_their_order_and_duration(self):
        from unittest.mock import patch
        clips = []
        start = 0
        for shade, frames in zip(("22", "66", "aa", "ee"), (1, 1, 1, 15)):
            style = dict(family="System", weight="Regular", size=64, italic=False,
                         color="#ffffff", background="#" + shade * 3)
            clips.append(dict(track="video", card=shade, cardStyle=style, start=start,
                              offset=0, frames=frames, layout="fit", fade=False))
            start += frames
        plan = dict(width=320, height=180, duration=start, clips=clips)
        with patch("backend.encoding.hardware_available", return_value=False):
            for fps in (30, 60):
                with self.subTest(fps=fps):
                    options = dict(formats=[], source="audio", fps=fps)
                    report = process(self.root, dict(op="export", plan=plan,
                                                     project=dict(markers=[]), options=options))
                    movie = self.root/"exports"/report["version"]/"video.mp4"
                    frames = ff("-i", movie, "-vf", "crop=16:16:0:0,scale=1:1",
                                "-pix_fmt", "gray", "-f", "rawvideo", "-")
                    expected = [34, 102, 170] + [238] * 15
                    self.assertEqual(len(frames), len(expected) * (fps // 30))
                    for i, value in enumerate(frames):
                        self.assertAlmostEqual(value, expected[i // (fps // 30)], delta=5)

    def test_extract_audio(self):
        import array
        media = self.root / "media"
        ff("-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
           "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
           "-f", "lavfi", "-i", "sine=frequency=880:duration=0.5",
           "-map", "0:v", "-map", "1:a", "-map", "2:a", media / "demo.mp4")
        job = dict(op="extract_audio", path="media/demo.mp4", stream=0, id="one")
        original = (media / "demo.mp4").read_bytes()
        self.assertEqual(process(self.root, dict(job, op="audio_streams")), 2)
        for stream, name in enumerate(("one", "two")):
            info = process(self.root, dict(job, stream=stream, id=name))
            self.assertEqual((info["kind"], info["frames"]), ("audio", 30))
            self.assertTrue(info["peaks"])
            self.assertEqual(run("ffprobe", "-v", "error", "-show_entries", "stream=sample_rate",
                                 "-of", "csv=p=0", media / (name + ".wav")).strip(), b"48000")
        self.assertEqual((media / "demo.mp4").read_bytes(), original)
        def samples(path):
            values = array.array("h")
            values.frombytes(run("ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", 1,
                                 "-ar", 48000, "-f", "s16le", "pipe:1"))
            return values
        second = samples(media / "two.wav")
        self.assertEqual(len(second), 48000)
        self.assertFalse(any(second[30000:]))
        self.assertNotEqual(second[:4800], samples(media / "one.wav")[:4800])
        for invalid in [dict(stream=2), dict(stream=-1), dict(id="../unsafe"), dict(path="../demo.mp4")]:
            with self.assertRaises(ValueError):
                process(self.root, {**job, **invalid})
        with self.assertRaises(FileExistsError):
            process(self.root, job)
        self.assertEqual(list((self.root / ".clawcut/tmp").iterdir()), [])
        video = dict(track="video", kind="video", path="media/demo.mp4", audio=True,
                     start=0, offset=7, frames=18, layout="fit", fade=False)
        separate = dict(video, track="clipAudio", kind="audio", path="media/one.wav")
        def render_audio(clips):
            plan = dict(width=320, height=180, duration=18, clips=clips)
            report = process(self.root, dict(op="export", plan=plan, project=dict(markers=[])))
            return samples(self.root / "exports" / report["version"] / "video.mp4")
        before = render_audio([video])
        after = render_audio([dict(video, audio=False), separate])
        self.assertEqual(len(before), len(after))
        self.assertGreater(max(before), 500)
        error = sum((a - b)**2 for a, b in zip(before, after))
        self.assertLess(error, 0.001 * sum(a*a for a in before))

    def test_moved_audio_finishes_after_picture(self):
        media = self.root / "media"
        ff("-f", "lavfi", "-i", "color=c=red:s=160x90:r=30:d=1", media / "demo.mp4")
        ff("-f", "lavfi", "-i", "sine=duration=1", media / "clip.wav")
        video = dict(track="video", kind="video", path="media/demo.mp4", audio=False,
                     start=0, offset=0, frames=30, layout="fit", fade=False)
        audio = dict(track="clipAudio", kind="audio", path="media/clip.wav", audio=True,
                     start=12, offset=0, frames=30, layout='fit')
        for clips in ([video, audio], [audio]):
            plan = dict(width=320, height=180, duration=42, clips=clips)
            result = process(self.root, dict(op="export", plan=plan, project=dict(markers=[])))
            movie = self.root / "exports" / result["version"] / "video.mp4"
            self.assertEqual(probe(movie)["frames"], 42)
            tail = run("ffmpeg", "-v", "error", "-ss", "1.1", "-i", movie, "-frames:v", "1",
                       "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")
            self.assertLess(max(tail), 10)
            samples = run("ffmpeg", "-v", "error", "-ss", "1.1", "-i", movie, "-vn",
                          "-f", "u8", "pipe:1")
            self.assertGreater(max(samples), 130)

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
        self.assertEqual(report["checks"][0], "48 frames at 60 fps · 640 × 360")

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
