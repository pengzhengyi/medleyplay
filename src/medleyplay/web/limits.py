"""How large a request's body may be."""

import sys
from typing import Final

MAX_REQUEST_BODY: Final = 8 * 1024 * 1024
"""Room for the largest body a route's model takes, such as thousands of songs, yet small
enough that no stray or hostile body can fill the server's memory."""

READS_ITS_OWN_LIMIT: Final = sys.maxsize
"""The body limit of a route that reads its body as it arrives and refuses it past a
limit of its own, saying which; the framework's answer would only say "Content Too Large"."""
