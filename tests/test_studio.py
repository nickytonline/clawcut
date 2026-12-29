"""File and rendering boundaries for the Blood window, without a display."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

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

    def test_shared_library_round_trip(self):
        a = studio.import_file(self.library, self.source, "Screen", library=True)
        self.assertEqual(list(studio.global_assets(self.library)), [a])
        b = studio.import_file(self.project, self.library/a["path"], a["name"])
        self.assertNotEqual(a["id"], b["id"])
        self.assertEqual(self.source.read_bytes(), (self.project/b["path"]).read_bytes())
        self.assertEqual(b["kind"], "image")
        (self.library/(a["id"]+".json")).write_text(json.dumps({**a, "path": "../Sample.png"}))
        self.assertEqual(list(studio.global_assets(self.library)), [])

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
        self.assertEqual(studio.service(self.project, self.base, doc, {**job, "op": "export"}),
                         "Exported to exports/v001")
        report = json.loads((self.project/"exports/v001/report.json").read_bytes())
        self.assertEqual(report["project"], doc)

    def test_disallows_source_outside_project(self):
        doc = dict(version=1, assets=[{"path": "../Sample.png"}], clips=[])
        (self.project/"project.json").write_text(json.dumps(doc))
        with self.assertRaises(ValueError):
            studio.open_project(self.project)
