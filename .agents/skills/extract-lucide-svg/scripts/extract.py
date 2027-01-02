"""Export exact Lucide artwork for the version used by Clawcut's renderer."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[4]
ICON = re.compile(r"package/icons/([a-z0-9]+(?:-[a-z0-9]+)*)\.svg")


def extract(archive, requested):
    files = {}
    matches = {name: [] for name in requested}
    with tarfile.open(archive, "r|gz") as package:
        for item in package:
            if not item.isfile():
                continue
            if item.name == "package/LICENSE":
                files["LICENSE"] = package.extractfile(item).read()
                continue
            match = ICON.fullmatch(item.name)
            if not match:
                continue
            slug = match[1]
            component = "".join(part.capitalize() for part in slug.split("-"))
            for name in (slug, component):
                if name in matches:
                    matches[name].append(slug)
            if slug in matches or component in matches:
                files[slug + ".svg"] = package.extractfile(item).read()

    for name, slugs in matches.items():
        if not slugs:
            raise ValueError(f"Unknown Lucide icon {name!r}. Check the component name or slug.")
        if len(slugs) > 1:
            raise ValueError(f"Ambiguous icon {name!r}. Choose one of {', '.join(slugs)}.")
    if not files.get("LICENSE"):
        raise ValueError("The Lucide archive is missing its license.")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("icons", nargs="+", help="React names or slugs, e.g. Cpu folder-lock")
    args = parser.parse_args()
    lock = json.loads((ROOT / "package-lock.json").read_text(encoding="utf-8"))
    version = lock["packages"]["node_modules/lucide-react"]["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        parser.error("Expected a pinned Lucide release in package-lock.json.")
    npm = shutil.which("npm")
    if not npm:
        parser.error("Run with mise exec to make npm available.")

    base = ROOT / "out" / "lucide-icons"
    base.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            subprocess.run(
                [npm, "pack", f"lucide-static@{version}", "--ignore-scripts", "--prefer-offline", "--loglevel=error"],
                cwd=tmp, check=True, stdout=subprocess.DEVNULL,
            )
            files = extract(Path(tmp) / f"lucide-static-{version}.tgz", args.icons)

        output = base / version
        output.mkdir(exist_ok=True)
        for name, data in files.items():
            path = output / name
            if path.exists() and path.read_bytes() != data:
                parser.error(f"Refusing to overwrite a different file at {path}.")
        for name, data in files.items():
            path = output / name
            if not path.exists():
                with path.open("xb") as stream:
                    stream.write(data)
            print(path.relative_to(ROOT))
    except (OSError, ValueError, tarfile.TarError, subprocess.CalledProcessError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
