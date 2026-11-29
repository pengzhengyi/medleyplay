"""Whether a file, folder or socket belongs to this account alone."""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.privacy import PRIVATE_SOCKETS, owned_privately
else:
    from medleyplay.host_os._posix.privacy import PRIVATE_SOCKETS, owned_privately

__all__ = ["PRIVATE_SOCKETS", "owned_privately"]
