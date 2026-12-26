"""Reuse Swift extraction only for identical, self-contained camera builds."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

SOURCE = Path("backend/camera.swift")
WORKFLOW = ".github/workflows/codeql-swift.yml"
POLICY = [WORKFLOW, ".github/scripts/swift_codeql.py", ".github/codeql"]
INPUTS = [SOURCE.as_posix(), "setup", *POLICY]


def command(*args, timeout=30):
    return subprocess.check_output(args, timeout=timeout)


def build_key():
    # A new source or SwiftPM manifest needs a coverage review and a new key.
    sources = command("git", "ls-files", "-z", "--", ":(icase)*.swift")
    if sources != b"backend/camera.swift\0" or SOURCE.is_symlink() or not SOURCE.is_file():
        sys.exit("Update Swift CodeQL coverage and its input key before changing the source list.")

    digest = hashlib.sha256()
    for value in (
        command("git", "ls-files", "-s", "-z", "--", *INPUTS),
        SOURCE.read_bytes(),
        os.fsencode(Path.cwd()),
        command("swiftc", "--version"),
        command("xcodebuild", "-version"),
        command("xcrun", "--sdk", "macosx", "--show-sdk-build-version"),
        command("sw_vers", "-buildVersion"),
    ):
        digest.update(value + b"\0")
    return digest.hexdigest()


def different(paths):
    return subprocess.run(["git", "diff", "--quiet", "HEAD^1", "HEAD", "--", *paths]).returncode != 0


def unchanged():
    return (
        os.environ["GITHUB_EVENT_NAME"] == "pull_request"
        and os.environ.get("GITHUB_BASE_REF") == "main"
        and not different(INPUTS)
    )


def artifact(repo, key):
    # A PR can write its own Actions caches and artifacts. Select by trusted
    # producer first, never by artifact name alone (a fork can be named main).
    base = f"repos/{repo}/actions"
    runs = f"{base}/workflows/codeql-swift.yml/runs?branch=main&status=success&per_page=100"
    for run in json.loads(command("gh", "api", runs))["workflow_runs"]:
        if (
            run["event"] in {"push", "schedule", "workflow_dispatch"}
            and run["head_branch"] == "main"
            and run["head_repository"]["full_name"] == repo
            and run["path"] == WORKFLOW
            and run["conclusion"] == "success"
        ):
            listing = json.loads(command("gh", "api", f"{base}/runs/{run['id']}/artifacts"))
            return next((item for item in listing["artifacts"]
                         if item["name"] == key and not item["expired"]), None)
    return None


def download(repo, item, staging):
    archive = staging / "artifact.zip"
    with archive.open("wb") as output:
        api = f"repos/{repo}/actions/artifacts/{item['id']}/zip"
        subprocess.run(["gh", "api", api], stdout=output, check=True, timeout=60)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if item["digest"] != f"sha256:{digest}":
        raise ValueError("artifact digest mismatch")
    with zipfile.ZipFile(archive) as payload:
        payload.extract("swift.zip", staging)


def prepare(staging, current):
    command(os.environ["CODEQL"], "database", "unbundle", "--name=swift",
            f"--target={staging}", staging / "swift.zip", timeout=60)
    candidate = staging / "swift"
    with zipfile.ZipFile(candidate / "src.zip") as sources:
        if sources.read(SOURCE.absolute().as_posix().lstrip("/")) != SOURCE.read_bytes():
            raise ValueError("archived Swift source mismatch")

    # The pinned analyze action accepts a finalized database. Keep the PR's
    # own generated suite and configuration from init, never main's results.
    if (
        not (current / "temp/config-queries.qls").is_file()
        or not (candidate / "db-swift").is_dir()
        or "inProgress:" in (candidate / "codeql-database.yml").read_text()
        or any((candidate / folder).exists() and any((candidate / folder).iterdir())
               for folder in ("temp", "results"))
    ):
        raise ValueError("unexpected CodeQL database layout")
    shutil.copytree(current / "temp", candidate / "temp", dirs_exist_ok=True)
    return candidate


def verify():
    root = Path(os.environ["RUNNER_TEMP"])
    with tempfile.TemporaryDirectory(dir=root) as directory:
        staging = Path(directory)
        shutil.copyfile(root / "swift.zip", staging / "swift.zip")
        candidate = prepare(staging, root / "check-swift")
        subprocess.run([os.environ["CODEQL"], "database", "run-queries", candidate], check=True)


def restore():
    root = Path(os.environ["RUNNER_TEMP"])
    current = root / "codeql_databases" / "swift"
    with tempfile.TemporaryDirectory(dir=root) as directory:
        staging = Path(directory)
        try:
            repo = os.environ["GITHUB_REPOSITORY"]
            item = artifact(repo, os.environ["DATABASE_KEY"])
            if not item:
                print("No matching main database. Running full extraction.")
                return False
            download(repo, item, staging)
            candidate = prepare(staging, current)
        except (OSError, KeyError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
            print(f"::warning::Swift database unavailable ({type(error).__name__}). Running full extraction.")
            return False

        # All optional operations finished before touching the initialized database.
        current.rename(staging / "initial")
        candidate.rename(current)
        print(f"Reusing Swift extraction from main artifact {item['id']}. Running fresh queries.")
        return True


if __name__ == "__main__":
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        if sys.argv[1] == "inputs":
            print(f"key={build_key()}", file=output)
            print(f"unchanged={str(unchanged()).lower()}", file=output)
            if os.environ["GITHUB_EVENT_NAME"] == "pull_request" and different(POLICY):
                print("verify=true", file=output)
        elif sys.argv[1] == "verify":
            verify()
        elif sys.argv[1] == "restore" and restore():
            print("hit=true", file=output)
