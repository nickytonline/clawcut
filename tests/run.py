"""Run the Python suite with a few independent processes.

Each test gets its own process. Classes with shared setup stay together.
Run it with python -m tests.run from the repository root.
Any arguments are passed to unittest unchanged, for focused runs.
"""
from concurrent.futures import ThreadPoolExecutor
import os
import re
import subprocess
import sys
import unittest

# FFmpeg uses several threads per test. Leave room for the editor and other work.
WORKERS = min(4, os.cpu_count() or 1)


def flatten(suite):
    for test in suite:
        if isinstance(test, unittest.TestSuite):
            yield from flatten(test)
        else:
            yield test


def shared(cls):
    return cls.setUpClass.__func__ is not unittest.TestCase.setUpClass.__func__


def groups():
    found = {}
    for test in flatten(unittest.defaultTestLoader.discover("tests")):
        cls = type(test)
        key = f"{cls.__module__}.{cls.__qualname__}" if shared(cls) else test.id()
        found.setdefault(key, []).append(test.id())
    return found


def run(names):
    # Discovery puts tests/ on the path. Match it so names resolve the same way.
    path = os.pathsep.join(filter(None, ["tests", os.environ.get("PYTHONPATH")]))
    return subprocess.run([sys.executable, "-m", "unittest", "-v", *names],
                          env=os.environ | {"PYTHONPATH": path}, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


def main():
    work = groups()
    expected = sum(map(len, work.values()))
    ran, failed = 0, []
    with ThreadPoolExecutor(WORKERS) as pool:
        for names, result in zip(work.values(), pool.map(run, work.values())):
            print(result.stdout, end="", flush=True)
            count = re.search(r"^Ran (\d+) tests? in", result.stdout, re.M)
            ran += int(count[1]) if count else 0
            if result.returncode:
                failed += names
    print(f"\nRan {ran} of {expected} tests in {len(work)} processes, {WORKERS} at a time")
    if failed:
        print("FAILED:", *failed, sep="\n  ")
    elif not expected or ran != expected:
        print("FAILED: some tests did not run")
    else:
        print("OK")
        return 0
    return 1


if __name__ == "__main__":
    if sys.argv[1:]:
        sys.exit(subprocess.run([sys.executable, "-m", "unittest", *sys.argv[1:]]).returncode)
    sys.exit(main())
