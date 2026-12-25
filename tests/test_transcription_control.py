import os
import subprocess
import sys
import unittest
from unittest.mock import patch

from backend import transcription_control as control


@unittest.skipUnless(os.name == "posix", "Requires POSIX process groups")
class TranscriptionControlTests(unittest.TestCase):
    def test_holds_preserve_only_the_remaining_active_time(self):
        reader, writer = os.pipe()
        self.addCleanup(os.close, reader)
        self.addCleanup(os.close, writer)
        # Exercise a real child with a simulated clock instead of waiting hours.
        now = 0
        waits = []

        def select(readers, _writes, _errors, timeout):
            nonlocal now
            if timeout == 0:
                return [], [], []
            waits.append(timeout)
            if len(waits) <= 2:
                now += 600
                os.write(writer, b"P")
                return [reader], [], []
            now += timeout
            return [], [], []

        def resume(fd):
            nonlocal now
            now += 8000
            os.write(writer, b"R")
            read_resume(fd)

        read_resume = control.wait_for_resume
        with (patch.object(control, "select") as events,
              patch.object(control, "time") as clock,
              patch.object(control, "wait_for_resume", resume)):
            clock.monotonic.side_effect = lambda: now
            events.select.side_effect = select
            with self.assertRaises(subprocess.TimeoutExpired):
                control.run_controlled([sys.executable, "-c", "import time; time.sleep(30)"], reader)
        self.assertEqual(waits, [7200, 6600, 6000])
