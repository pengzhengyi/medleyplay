"""Whether a file or folder belongs to this account alone."""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.privacy import owned_privately
else:
    from medleyplay.host_os._posix.privacy import owned_privately

__all__ = ["owned_privately"]
