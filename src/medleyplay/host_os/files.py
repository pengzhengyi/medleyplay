"""Opening, reading and syncing files the same way on every system.

`OPEN_NOFOLLOW`, `OPEN_NONBLOCK` and `OPEN_BINARY` are `0` where the system has no
such flag, so a caller can always combine them with `os.open`'s other flags. Every
`os.open` of a file's contents, read or written as bytes, passes `OPEN_BINARY`.
`OPEN_FOLDER` opens a folder on POSIX; Windows can't open a folder this way.
"""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.files import (
        OPEN_BINARY,
        OPEN_FOLDER,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        read_at,
        sync_folder,
    )
else:
    from medleyplay.host_os._posix.files import (
        OPEN_BINARY,
        OPEN_FOLDER,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        read_at,
        sync_folder,
    )

__all__ = ["OPEN_BINARY", "OPEN_FOLDER", "OPEN_NOFOLLOW", "OPEN_NONBLOCK", "read_at", "sync_folder"]
