"""Exit codes `medleyplay` gives an app that starts it, beyond 0 for success and 1 for failure.

An app supervising the server tells these apart from a crash: neither is worth
starting the server again for.
"""

from typing import Final

FOLDER_IN_USE: Final = 10
"""Another server, or another operation, is using the data folder."""

PORT_BUSY: Final = 11
"""Another program holds the port the server was asked to listen on."""

SERVER_NAME_BUSY: Final = 12
"""Another server holds the requested live name."""
