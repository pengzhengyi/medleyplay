"""Limits on what a process may write.

`ENFORCES_FILE_SIZE` says whether `file_size_limit` stops a write itself; where it
doesn't, the caller checks the file's size after writing.
"""

import sys
from typing import Final

from medleyplay.host_os.limit_errors import FileTooLargeError

if sys.platform == "win32":
    from medleyplay.host_os._windows.limits import file_size_limit

    ENFORCES_FILE_SIZE: Final = False
else:
    from medleyplay.host_os._posix.limits import file_size_limit

    ENFORCES_FILE_SIZE: Final = True

__all__ = ["ENFORCES_FILE_SIZE", "FileTooLargeError", "file_size_limit"]
