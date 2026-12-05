"""A process's peak memory, measured the same way on every system."""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.memory import peak_memory
else:
    from medleyplay.host_os._posix.memory import peak_memory

__all__ = ["peak_memory"]
