"""The media worker loads only the native engine shipped beside the app."""
import ctypes
from functools import cache
import json
from pathlib import Path
import sys


@cache
def runtime():
    suffix = {"darwin": "dylib", "win32": "dll"}.get(sys.platform, "so")
    library = Path(__file__).resolve().parents[1] / "out" / ("clawcut." + suffix)
    native = ctypes.CDLL(str(library))
    native.cc_run.argtypes = [ctypes.c_char_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
    native.cc_run.restype = ctypes.c_int32
    native.cc_side.argtypes = [ctypes.c_int32, ctypes.c_bool]
    native.cc_side.restype = ctypes.c_int32
    native.blood_last_trap_code.argtypes = []
    native.blood_last_trap_code.restype = ctypes.c_int32
    return native


def call(op, **fields):
    native = runtime()
    data = json.dumps(dict(op=op, **fields), allow_nan=False).encode()
    capacity = 1024
    while True:
        result = ctypes.create_string_buffer(capacity)
        size = native.cc_run(data, len(data), result, capacity)
        if native.blood_last_trap_code() or size <= 0:
            raise ValueError(f"Blood rejected the {op} request")
        if size <= capacity:
            return json.loads(result[:size])
        capacity = size


def bounds(layout, width, height):
    native = runtime()
    return tuple(native.cc_side(n, layout == "inset") for n in (width, height))
