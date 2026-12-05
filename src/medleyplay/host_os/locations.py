"""Where the server's folders are on each system."""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.locations import (
        canonical_folder,
        names_a_stream,
        runtime_prefix,
        runtime_root,
        spelling_key,
        user_home,
    )
else:
    from medleyplay.host_os._posix.locations import (
        canonical_folder,
        names_a_stream,
        runtime_prefix,
        runtime_root,
        spelling_key,
        user_home,
    )

__all__ = [
    "canonical_folder",
    "names_a_stream",
    "runtime_prefix",
    "runtime_root",
    "spelling_key",
    "user_home",
]
