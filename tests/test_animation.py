from unittest import TestCase
from backend.animation import camera_moves
import struct


class MotionTest(TestCase):
    def test_limits_camera_data_before_native_render(self):
        move = (1, -1, .5, 20.)
        self.assertEqual(camera_moves(struct.pack("<4d", *move)), [(1.2, .1, -.05, 20.)])
        for value in [float("nan"), float("inf"), 1.01, -1]:
            with self.assertRaises(ValueError):
                camera_moves(struct.pack("<4d", value, 0, 0, 0))
