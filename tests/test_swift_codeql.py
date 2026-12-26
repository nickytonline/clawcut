"""Exercise the Swift CI trust boundary without GitHub, Xcode or CodeQL."""
from contextlib import ExitStack, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

path = Path(__file__).resolve().parents[1] / ".github/scripts/swift_codeql.py"
spec = importlib.util.spec_from_file_location("swift_codeql", path)
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)


class SwiftCodeQL(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(redirect_stdout(io.StringIO()))
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.current = root / "codeql_databases/swift"
        (self.current / "temp").mkdir(parents=True)
        (self.current / "temp/config-queries.qls").write_text("PR suite")
        self.source = root / "camera.swift"
        self.source.write_text("import Metal")
        stack.enter_context(patch.object(ci, "SOURCE", self.source))
        stack.enter_context(patch.dict(os.environ, {
            "RUNNER_TEMP": str(root), "GITHUB_REPOSITORY": "owner/repo", "DATABASE_KEY": "key",
            "GITHUB_EVENT_NAME": "pull_request", "GITHUB_BASE_REF": "main", "CODEQL": "codeql",
        }))

    def test_coverage_and_key(self):
        def build(sources=b"backend/camera.swift\0", sdk=b"SDK"):
            with patch.object(ci, "command", side_effect=[sources, b"files", b"swift", b"xcode", sdk, b"os"]):
                return ci.build_key()

        baseline = build()
        self.assertNotEqual(baseline, build(sdk=b"new"))
        self.source.write_text("import Foundation")
        self.assertNotEqual(baseline, build())
        for sources in (b"", b"else.swift\0", b"backend/camera.swift\0Package.swift\0"):
            with self.assertRaises(SystemExit):
                build(sources)

    def test_only_unchanged_prs_can_reuse(self):
        with patch.object(subprocess, "run") as diff:
            diff.return_value.returncode = 0
            self.assertTrue(ci.unchanged())
            for event in ("push", "schedule", "workflow_dispatch"):
                with patch.dict(os.environ, GITHUB_EVENT_NAME=event):
                    self.assertFalse(ci.unchanged())
            for status in (1, 128):
                diff.return_value.returncode = status
                self.assertFalse(ci.unchanged())

    def test_trusted_producer_and_exact_key(self):
        main = dict(id=12, head_branch="main", head_repository={"full_name": "owner/repo"},
                    event="push", path=ci.WORKFLOW, conclusion="success")
        runs = [main | {"id": 1} | changes for changes in [
            {"event": "pull_request"}, {"head_repository": {"full_name": "fork/repo"}},
            {"conclusion": "failure"}, {"head_branch": "other"}, {"path": "another.yml"},
        ]]
        match = dict(name="key", expired=False, id=42)
        with patch.object(ci, "command", side_effect=[
            json.dumps({"workflow_runs": runs + [main]}),
            json.dumps({"artifacts": [match | {"expired": True}, match | {"name": "old"}, match]}),
        ]) as api:
            self.assertEqual(ci.artifact("owner/repo", "key"), match)
            self.assertEqual(api.call_args.args[-1], "repos/owner/repo/actions/runs/12/artifacts")

    def test_miss_or_failed_download_leaves_tracing_ready(self):
        for result in (None, subprocess.TimeoutExpired("gh", 30), KeyError("digest")):
            with patch.object(ci, "artifact", side_effect=[result]):
                self.assertFalse(ci.restore())
                self.assertTrue((self.current / "temp/config-queries.qls").is_file())

    def test_digest_source_and_fresh_queries(self):
        payload = io.BytesIO()
        with zipfile.ZipFile(payload, "w") as archive:
            archive.writestr("swift.zip", "database")
        item = dict(id=42, digest="wrong")
        source = self.source.read_bytes()

        def unbundle(*args, **kwargs):
            folder = args[-1].parent / "swift"
            (folder / "db-swift").mkdir(parents=True)
            (folder / "codeql-database.yml").write_text("primaryLanguage: swift")
            if previous_results:
                (folder / "results").mkdir()
                (folder / "results/stale.bqrs").touch()
            with zipfile.ZipFile(folder / "src.zip", "w") as files:
                files.writestr(self.source.absolute().as_posix().lstrip("/"), source)

        def download(*args, stdout, **kwargs):
            stdout.write(payload.getvalue())

        with patch.object(ci, "artifact", return_value=item), \
                patch.object(subprocess, "run", side_effect=download), \
                patch.object(ci, "command", side_effect=unbundle) as cli:
            self.assertFalse(ci.restore())
            cli.assert_not_called()
            item["digest"] = "sha256:" + hashlib.sha256(payload.getvalue()).hexdigest()
            previous_results = True
            self.assertFalse(ci.restore())
            previous_results = False
            self.source.write_text("changed")
            self.assertFalse(ci.restore())
            self.source.write_bytes(source)
            self.assertTrue(ci.restore())
            self.assertTrue((self.current / "db-swift").is_dir())
            self.assertEqual((self.current / "temp/config-queries.qls").read_text(), "PR suite")
