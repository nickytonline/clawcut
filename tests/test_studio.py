"""File and rendering boundaries for the Blood window, without a display."""
import json
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

from backend import blood_engine, studio


class TestStudio(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name).resolve()
        self.project = self.base/"Sample project"
        self.project.mkdir()
        self.library = self.base/"Shared"
        self.library.mkdir()
        self.source = self.base/"Sample.png"
        Image.new("RGB", (320, 180), "#339955").save(self.source)

    @unittest.skipUnless(sys.platform == "darwin", "macOS Dock")
    def test_mac_window_uses_the_electron_dock_icon(self):
        icon = Path(__file__).resolve().parents[1]/"desktop"/"icons"/"icon.png"
        self.assertEqual(studio.BINARY.with_name("icon.png").read_bytes(), icon.read_bytes())

    def test_shared_library_round_trip(self):
        a = studio.import_file(self.library, self.source, "Screen", library=True)
        self.assertEqual(list(studio.global_assets(self.library)), [a])
        b = studio.import_file(self.project, self.library/a["path"], a["name"])
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(self.source.read_bytes(), (self.project/b["path"]).read_bytes())
        self.assertEqual(b["kind"], "image")
        (self.library/(a["id"]+".json")).write_text(json.dumps({**a, "path": "../Sample.png"}))
        self.assertEqual(list(studio.global_assets(self.library)), [])

    def test_local_picker_cancellation_and_new_project_validation(self):
        job = dict(op="folder", create=True)
        with patch.object(studio.studio_files, "pick_folder", return_value=""):
            result = studio.media_job(self.project, self.base, dict(assets=[]), [], job)
            self.assertEqual(result, {"status": "cancelled"})
        with patch.object(studio.studio_files, "pick_folder", return_value=str(self.project)):
            result = studio.media_job(self.project, self.base, dict(assets=[]), [], job)
        self.assertEqual(result["project"]["name"], self.project.name)
        self.assertEqual(result["folder"], str(self.project.resolve()))
        original = (self.project/"project.json").read_bytes()
        with self.assertRaises(ValueError):
            studio.studio_files.folder(str(self.project), True)
        self.assertEqual((self.project/"project.json").read_bytes(), original)
        with self.assertRaises(ValueError):
            studio.read_project(self.library, "../Sample project/project.json")

    def test_utf8_bom_is_preserved_in_the_save_baseline(self):
        raw = json.dumps(dict(version=1, assets=[], clips=[])).encode('utf-8-sig')
        (self.project/"project.json").write_bytes(raw)
        doc, baseline = studio.read_project(self.project, "project.json")
        self.assertEqual(doc["version"], 1)
        self.assertEqual(baseline, raw)

    def test_startup_picker_cancel_publishes_no_project(self):
        for create in (False, True):
            output = StringIO()
            with patch.object(studio.studio_files, "pick_folder", return_value="") as picker, redirect_stdout(output):
                studio.worker(self.base, dict(project="", create=create), None)
            picker.assert_called_once_with(create)
            self.assertEqual(output.getvalue(), "cancel\n")
            self.assertFalse((self.base/"input.json").exists())

    def test_pause_scan_uses_project_assets_and_aborts_on_decode_failure(self):
        doc = dict(assets=[dict(id="v", path="media/video.mov"), dict(id="a", path="media/audio.wav")])
        scans = [dict(asset=asset, offset=i*30, frames=120, includeEdges=True, path="../outside")
                 for i, asset in enumerate(["a", "v", "a"])]
        with patch.object(studio.media, "process", side_effect=[dict(reason="silent"), ValueError]) as process:
            with self.assertRaises(ValueError):
                studio.media_job(self.project, self.base, doc, [], dict(op="scan", scans=scans))
            self.assertEqual([c.args for c in process.call_args_list], [
                (self.project, dict(op="review-pauses", path="media/audio.wav", offset=0, frames=120, includeEdges=True)),
                (self.project, dict(op="review-pauses", path="media/video.mov", offset=30, frames=120, includeEdges=True)),
            ])

    def test_cancel_pause_scan_stops_before_the_next_take(self):
        doc = dict(assets=[dict(id="v", path="media/video.mov")])
        scan = dict(asset="v", offset=0, frames=120, includeEdges=False)
        job = dict(op="scan", scans=[scan]*8)
        with patch.object(studio.media, "process", return_value=dict(ranges=[])) as process:
            result = studio.media_job(self.project, self.base, doc, [], job,
                                      stopped=lambda: process.called)
            self.assertEqual(result, {"status": "cancelled"})
            self.assertEqual(process.call_count, 1)

    def test_cancel_pause_scan_kills_and_reaps_an_active_tool(self):
        # Stand in for a decode that has not yet returned any levels.
        child = None
        spawn = subprocess.Popen

        def capture(*args, **kwargs):
            nonlocal child
            child = spawn(*args, **kwargs)
            return child

        with patch.object(studio.subprocess, "Popen", side_effect=capture):
            with self.assertRaises(InterruptedError):
                studio.scan_command([sys.executable, "-c", "import time; time.sleep(5)"],
                                    stopped=lambda: child is not None)
        self.assertIsNotNone(child.returncode)
        self.assertNotEqual(child.returncode, 0)

    def test_native_frame_and_export(self):
        asset = studio.import_file(self.project, self.source, "Chart")
        clip = dict(asset=asset["id"], id="first", track="video", start=0, offset=0,
                    frames=3, layout="fit", muted=False, fade=False)
        cut = dict(clips=[clip], notes=[], markers=[], portrait=False)
        doc = dict(version=1, name="Sample", assets=[asset], **cut)
        (self.project/"project-copy.json").write_text(json.dumps(doc))
        self.assertEqual(studio.open_project(self.project, "project-copy.json"), doc)
        plan = blood_engine.call("compile", clips=[clip], assets=[asset])
        job = dict(op="frame", rev=4, frame=1, cut=cut, plan=plan)
        studio.service(self.project, self.base, doc, job)
        frame = (self.base/"4-1.rgba").read_bytes()
        self.assertEqual(len(frame), 1280*720*4)
        self.assertGreater(frame[1], frame[0])
        dest = self.base/"Chart.mp4"
        options = dict(fps=30, formats=[], source="markers", resolution="1080p",
                       path=str(dest), rememberResolution=True)
        export = {**job, "op": "export", "options": options}
        with patch.object(studio.studio_files, "confirm", return_value=False):
            result = studio.media_job(self.project, self.base, doc, [], export)
            self.assertEqual(result, {"status": "cancelled"})
        self.assertFalse(dest.exists())
        with patch.object(studio.studio_files, "confirm", return_value=True):
            result = studio.media_job(self.project, self.base, doc, [], export)
        self.assertEqual((result["status"], result["version"]), ("exported", "v001"))
        self.assertTrue(result["remembered"])
        self.assertEqual(result["resolution"], "1080p")
        self.assertEqual(dest.read_bytes(), (self.project/"exports/v001/video.mp4").read_bytes())
        report = json.loads((self.project/"exports/v001/report.json").read_bytes())
        self.assertEqual(report["project"], doc)

    def test_blood_preview_matches_export_graph_and_respects_cut(self):
        path = self.project/"media"/"motion.mp4"
        path.parent.mkdir()
        studio.media.ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1",
                        "-c:v", "libx264", path)
        clip = dict(track="video", start=30, offset=3, frames=16, path="media/motion.mp4",
                    kind="video", layout="inset", openingHold=4, fade=True)
        plan = dict(clips=[clip], width=1080, height=1920)
        studio.preview(self.project, self.base, plan, 7, 30)
        studio.preview(self.project, self.base, plan, 7, 42)
        expected = studio.media.ff(*studio.media.safe, "-i", path, "-an", "-vf",
                                   studio.media.picture(clip, 720, 1280)
                                   + ",scale=404:720,pad=1280:720:(ow-iw)/2:0:color=0x0d101a",
                                   "-frames:v", 16, "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1")
        size = 1280*720*4
        for i in range(16):
            self.assertEqual((self.base/f"7-{30+i}.rgba").read_bytes(),
                             expected[i*size:(i+1)*size])
        self.assertFalse((self.base/"7-46.rgba").exists())
        studio.preview(self.project, self.base, plan, 8, 46)
        self.assertEqual((self.base/"8-46.rgba").read_bytes(), bytes(size))

    def test_full_rate_preview_keeps_both_pictures_on_a_seek_and_stops_at_the_cut(self):
        path = self.base/"motion.mp4"
        studio.media.ff("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=60:duration=0.5",
                        "-c:v", "libx264", path)
        clip = dict(start=30, offset=2, frames=5, path=str(path), reader="", seek=0,
                    layout="fit", openingHold=0, fade=False)
        request = dict(revision=9, frame=33, fps=60, count=30, portrait=False, source=clip)
        subprocess.run([studio.PREVIEW, self.base], input=json.dumps(request).encode()+b"\n",
                       check=True, timeout=30)
        expected = studio.media.ff(*studio.media.safe, "-i", path, "-an", "-vf",
                                   studio.media.picture(clip, 1280, 720, fps=60)+",trim=start_frame=6",
                                   "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1")
        size = 1280*720*4
        self.assertEqual(len(expected), 4*size)
        self.assertNotEqual(expected[:size], expected[size:2*size])
        self.assertEqual(sorted(f.name for f in self.base.glob("9-*")), [f"9-{i}.rgba" for i in range(66, 70)])
        for i in range(4):
            self.assertEqual((self.base/f"9-{66+i}.rgba").read_bytes(), expected[i*size:(i+1)*size])

    def test_blood_preview_rejects_invalid_timing_before_publication(self):
        import subprocess
        asset = studio.import_file(self.project, self.source, "Image")
        clip = dict(track="video", start=0, frames=5, offset=0, kind="image", path=asset["path"],
                    layout="fit", fade=False, openingHold=31)
        with self.assertRaises(subprocess.CalledProcessError):
            studio.preview(self.project, self.base, dict(clips=[clip], width=1920, height=1080), 9, 0)
        self.assertFalse(list(self.base.glob("9-*.rgba")))

    def test_disallows_source_outside_project(self):
        doc = dict(version=1, assets=[{"path": "../Sample.png"}], clips=[])
        (self.project/"project.json").write_text(json.dumps(doc))
        with self.assertRaises(ValueError):
            studio.open_project(self.project)

    def test_global_library_follows_documents_settings_and_session_override(self):
        files = studio.studio_files
        docs = self.base/"Documents"
        default = docs/"Clawcut"/"global-assets"
        settings = self.base/"settings.json"
        with patch.object(files, "documents", return_value=docs), \
             patch.object(files, "settings_directory", return_value=self.base):
            self.assertEqual(files.global_directory(), default)
            self.assertTrue(default.is_dir())
            settings.write_text(json.dumps({"globalAssetsDirectory": str(self.library)}))
            self.assertEqual(files.global_directory(), self.library)
            self.assertEqual(files.global_directory(default), default)
            offline = self.base/"offline"
            settings.write_text(json.dumps({"globalAssetsDirectory": str(offline)}))
            with self.assertRaises(ValueError):
                files.global_directory()
            self.assertFalse(offline.exists())

    def test_library_rename_move_and_delete_preserve_original_files(self):
        from collections import deque
        project = [studio.import_file(self.project, self.source, "Original")]
        shared = []
        def submit(op, name, global_source=True):
            return studio.transfer(self.project, self.library, project, shared, deque(),
                                   dict(op=op, shared=global_source, index=0, name=name))
        item = submit("move", "Shared", False)
        submit("rename", "Renamed")
        self.assertEqual(list(studio.global_assets(self.library))[0]["name"], "Renamed")
        with self.assertRaises(ValueError):
            submit("move", "Renamed")
        copy = submit("copy", "Renamed")
        self.assertEqual(len(list(studio.global_assets(self.library))), 1)
        submit("delete", "")
        self.assertEqual(list(studio.global_assets(self.library)), [])
        self.assertEqual(len(project), 2)
        self.assertEqual(copy["name"], "Renamed")
        self.assertTrue((self.library/item["path"]).is_file())
        self.assertTrue((self.project/project[0]["path"]).is_file())
        with self.assertRaises(OSError):
            submit("delete", "")
        with self.assertRaises(ValueError):
            submit("delete", "", False)

    def test_extract_audio_from_video(self):
        from collections import deque
        video = self.base/"demo.mp4"
        studio.media.ff("-f", "lavfi", "-i", "color=black:s=160x90:r=30:d=1",
                        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=1",
                        "-c:v", "libx264", "-c:a", "aac", video)
        assets = [studio.import_file(self.project, video, "Demo")]
        audio = studio.transfer(self.project, None, assets, [], deque(),
                                dict(op="extract", shared=False, index=0, name="Demo"))
        self.assertEqual(len(assets), 2)
        self.assertEqual(audio["kind"], "audio")
        self.assertEqual(audio["frames"], assets[0]["frames"])
        self.assertEqual(audio["extractedFrom"], dict(asset=assets[0]["id"], stream=0))
        self.assertTrue((self.project/audio["path"]).is_file())

    def test_file_picker_cancel_and_accepted_selection(self):
        from collections import deque
        from io import StringIO
        from types import SimpleNamespace
        assets, pending = [], deque()

        def choose(name):
            request = SimpleNamespace(returncode=0, stdout=StringIO(json.dumps(name)))
            return studio.receive_import(request, self.project, assets, pending)

        self.assertEqual(choose(""), b"cancel")
        self.assertEqual(choose(str(self.base/"missing.jpg")), b"null")
        self.assertFalse(assets)
        selected = json.loads(choose(str(self.source)))
        self.assertEqual(assets, [selected])
        self.assertEqual(pending.pop(), (self.project, 0, selected))

    def test_monitor_boundaries_use_project_samples_and_music_gain(self):
        from array import array
        import io
        import subprocess
        import wave
        from backend import studio_audio
        path = self.base/"level.wav"
        with wave.open(str(path), "wb") as signal:
            signal.setnchannels(2)
            signal.setsampwidth(2)
            signal.setframerate(48000)
            signal.writeframes(b"\x00\x00"*3200+b"\x10\x27"*6400)
        assets = [studio.import_file(self.project, path, "Level")]
        cue = dict(index=0, shared=False, offset=1, frames=2, delay=1, music=True)
        args = studio_audio.decoder(self.project, None, assets, [], [cue])
        raw = subprocess.check_output(args)
        with wave.open(io.BytesIO(raw)) as audio:
            self.assertEqual(audio.getframerate(), 48000)
            pcm = array("h", audio.readframes(4801))
        self.assertEqual(len(pcm), 9600)
        self.assertEqual(max(pcm[:3200]), 0)
        self.assertAlmostEqual(pcm[3200], 1800, delta=2)
        with self.assertRaises(ValueError):
            studio_audio.decoder(self.project, None, assets, [], [dict(cue, index=-1)])
        with self.assertRaises(ValueError):
            studio_audio.decoder(self.project, None, assets, [], [dict(cue, frames=3)])
        with self.assertRaises(ValueError):
            studio_audio.decoder(self.project, None, assets, [], [cue]*25)
