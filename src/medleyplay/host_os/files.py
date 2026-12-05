"""Opening, reading, syncing and replacing files the same way on every system.

`OPEN_NOFOLLOW`, `OPEN_NONBLOCK` and `OPEN_BINARY` are `0` where the system has no
such flag, so a caller can always combine them with `os.open`'s other flags. Every
`os.open` of a file's contents, read or written as bytes, passes `OPEN_BINARY`.

A file the server reads, such as a stream's audio, is opened with `open_read` or
`Folder.open_read`, so on Windows it can still be replaced or removed meanwhile.
Files that others may hold are replaced and removed with `replace` and `remove`,
which on Windows wait up to a second for a busy file and then raise
`FileBusyError`; `Folder.remove` doesn't wait.
`open_folder` pins a folder on POSIX, so its entries are reached through it even if
its name moves; on Windows a `Folder` is reached by its path.
"""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.files import (
        OPEN_BINARY,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        Folder,
        open_folder,
        open_read,
        read_at,
        remove,
        replace,
        sync_file,
        sync_folder,
    )
else:
    from medleyplay.host_os._posix.files import (
        OPEN_BINARY,
        OPEN_NOFOLLOW,
        OPEN_NONBLOCK,
        Folder,
        open_folder,
        open_read,
        read_at,
        remove,
        replace,
        sync_file,
        sync_folder,
    )

__all__ = [
    "OPEN_BINARY",
    "OPEN_NOFOLLOW",
    "OPEN_NONBLOCK",
    "Folder",
    "open_folder",
    "open_read",
    "read_at",
    "remove",
    "replace",
    "sync_file",
    "sync_folder",
]
