from unittest import TestCase
from backend.animation import camera_moves
import struct


class MotionTest(TestCase):
    def test_limits_camera_data_before_native_render(self):
        move = (1.25, .05, -.08, 20.)
        self.assertEqual(camera_moves(struct.pack("<4d", *move)), [move])
        for value in [float("nan"), float("inf"), 11, 0, -1]:
            with self.assertRaises(ValueError):
                camera_moves(struct.pack("<4d", value, 0, 0, 0))
