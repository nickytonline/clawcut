from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch
from backend.encoding import encode, hardware_available


class EncoderTest(TestCase):
    @patch("backend.encoding.hardware_available", return_value=True)
    def test_hardware_and_retry(self, probe):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "video.mp4"
            def hardware(*args):
                self.assertIn("h264_videotoolbox", args)
                args[-1].write_bytes(b"encoded")
            for edge, bitrate in ((1080, "18M"), (1440, "32M"), (2160, "60M")):
                encoder = Mock(side_effect=hardware)
                self.assertEqual(encode(encoder, [], [], path, short_edge=edge), "h264_videotoolbox")
                self.assertIn(bitrate, encoder.call_args.args)
                self.assertEqual(path.read_bytes(), b"encoded")
                path.unlink()
            ff = Mock(side_effect=[ValueError("busy"), None])
            self.assertEqual(encode(ff, ["input"], ["output"], path, True), "libx264")
            self.assertIn("ultrafast", ff.call_args.args)
            self.assertIn("libx264", ff.call_args.args)
            self.assertEqual(ff.call_args.args[-1], path)

    @patch.dict("os.environ", CLAWCUT_VIDEO_ENCODER="software")
    @patch("backend.encoding.subprocess.run")
    def test_force_cpu(self, run):
        self.assertFalse(hardware_available())
        run.assert_not_called()
