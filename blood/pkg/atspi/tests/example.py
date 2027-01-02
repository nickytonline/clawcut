"""Exercise the example over a private AT-SPI bus with an X11 display."""
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi, GLib


def wait_for(check):
    end = time.monotonic() + 8
    while time.monotonic() < end:
        if result := check():
            return result
        GLib.MainContext.default().iteration(False)
        time.sleep(0.02)
    raise AssertionError(check)


def children(node):
    for index in range(node.get_child_count()):
        child = node.get_child_at_index(index)
        if child:
            yield child
            yield from children(child)


def x(*args):
    return subprocess.check_output(["xdotool", *args], text=True, timeout=10).strip()


def check(binary, enabled, **env):
    with subprocess.Popen([binary], env={**os.environ, **env}) as proc:
        try:
            window = x("search", "--sync", "--onlyvisible", "--pid", str(proc.pid))
            x("windowfocus", "--sync", window)
            x("key", "Tab")
            desktop = Atspi.get_desktop(0)

            def application():
                for i in range(desktop.get_child_count()):
                    app = desktop.get_child_at_index(i)
                    if app and app.get_process_id() == proc.pid:
                        return app
                return None

            if not enabled:
                assert proc.poll() is None and not application()
                return

            app = wait_for(application)
            assert app.get_name() == "Reader example"

            def find(name):
                return next((n for n in children(app) if n.get_name() == name), None)

            search = wait_for(lambda: find("Search"))
            assert search.get_role() == Atspi.Role.ENTRY
            assert Atspi.Component.grab_focus(search)
            wait_for(lambda: search.get_state_set().contains(Atspi.StateType.FOCUSED))
            x("type", "--delay", "40", "café")
            wait_for(lambda: Atspi.Text.get_text(search, 0, -1) == "café")
            x("key", "shift+Left")
            wait_for(lambda: Atspi.Text.get_n_selections(search) == 1)
            span = Atspi.Text.get_selection(search, 0)
            assert (span.start_offset, span.end_offset) == (3, 4)
            assert Atspi.Text.get_caret_offset(search) == 3
            button = find("Next page")
            assert button.get_role() == Atspi.Role.PUSH_BUTTON
            assert Atspi.Action.do_action(button, 0)
            wait_for(lambda: find("Page 2"))
            assert Atspi.Text.get_text(search, 0, -1) == "café"
        finally:
            proc.terminate()
            proc.wait(timeout=5)


os.environ.pop("NO_AT_BRIDGE", None)
Atspi.init()
try:
    example = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory() as tmp:
        standalone = shutil.copy(example, Path(tmp) / "standalone")
        # The working directory has the bridge, but the executable's does not.
        os.chdir(example.parent)
        check(standalone, False)
        lib = "libblood-atspi.so"
        (Path(tmp) / lib).symlink_to(example.parent / lib)
        check(standalone, False)
        check(example, False, NO_AT_BRIDGE="1")
        check(example, True)
finally:
    Atspi.exit()
