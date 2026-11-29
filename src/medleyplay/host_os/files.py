"""Opening, reading and syncing files the same way on every system.

`OPEN_NOFOLLOW` and `OPEN_NONBLOCK` are `0` where the system has no such flag, so
a caller can always combine them with `os.open`'s other flags.
"""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.files import (
        OPEN_FOLDER,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        read_at,
        sync_folder,
    )
else:
    from medleyplay.host_os._posix.files import (
        OPEN_FOLDER,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        read_at,
        sync_folder,
    )

__all__ = ["OPEN_FOLDER", "OPEN_NOFOLLOW", "OPEN_NONBLOCK", "read_at", "sync_folder"]
