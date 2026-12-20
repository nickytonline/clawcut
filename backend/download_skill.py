"""Ask macOS to make the user-selected skill available for a local copy."""
import ctypes
import os
import stat
import sys


def download(path):
    mode = os.lstat(path).st_mode
    if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
        return
    flags = os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW_ANY", os.O_NOFOLLOW)
    fd = os.open(path, flags)
    try:
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            for name in os.listdir(fd):
                if not name.startswith("."):
                    download(os.path.join(path, name))
        else:
            # Reading a byte asks the file provider to fetch the contents.
            os.read(fd, 1)
    finally:
        os.close(fd)


if __name__ == "__main__":
    if sys.platform != "darwin":
        raise SystemExit(1)
    # sys/resource.h: IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES,
    # IOPOL_SCOPE_PROCESS, IOPOL_MATERIALIZE_DATALESS_FILES_ON.
    # Only this short-lived helper opts in, never Electron or the agent.
    if ctypes.CDLL(None).setiopolicy_np(3, 0, 2) != 0:
        raise SystemExit(1)
    download(sys.argv[1])
