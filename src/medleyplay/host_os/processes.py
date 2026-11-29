"""Children of the server that end together with everything they start.

`NEW_SESSION` and `CREATION_FLAGS` are the `subprocess.Popen` arguments that give a
child its own group and no console. `ChildTree` follows a started child and kills its
whole tree. `HANDS_DOWN_DESCRIPTORS` says whether a child can inherit a descriptor
the server holds, such as a locked file.
"""

import sys

if sys.platform == "win32":
    from medleyplay.host_os._windows.processes import (
        CREATION_FLAGS,
        HANDS_DOWN_DESCRIPTORS,
        NEW_SESSION,
        ChildTree,
        command_line,
        end_own_tree,
        end_stale,
    )
else:
    from medleyplay.host_os._posix.processes import (
        CREATION_FLAGS,
        HANDS_DOWN_DESCRIPTORS,
        NEW_SESSION,
        ChildTree,
        command_line,
        end_own_tree,
        end_stale,
    )

__all__ = [
    "CREATION_FLAGS",
    "HANDS_DOWN_DESCRIPTORS",
    "NEW_SESSION",
    "ChildTree",
    "command_line",
    "end_own_tree",
    "end_stale",
]
