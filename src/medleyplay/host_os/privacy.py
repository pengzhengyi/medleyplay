"""Whether a file, folder or socket belongs to this account alone, and making one so."""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.privacy import (
        PRIVATE_SOCKETS,
        make_private_folder,
        owned_privately,
    )
else:
    from medleyplay.host_os._posix.privacy import (
        PRIVATE_SOCKETS,
        make_private_folder,
        owned_privately,
    )

__all__ = ["PRIVATE_SOCKETS", "make_private_folder", "owned_privately"]
