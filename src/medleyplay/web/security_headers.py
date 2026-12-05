"""The headers on every answer that keep other sites from framing the app or sniffing a type."""

from typing import Final

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

SECURITY_HEADERS: Final = (
    ("X-Frame-Options", "DENY"),
    ("Content-Security-Policy", "frame-ancestors 'none'"),
    ("X-Content-Type-Options", "nosniff"),
)
"""Refusing frames keeps another site from laying the player under a decoy and taking a
click; `nosniff` keeps a browser from running an answer as a type it guessed."""


class SecurityHeaders:
    """Add `SECURITY_HEADERS` to every HTTP answer that doesn't set them itself.

    The headers go on as the answer starts, so a stream is never held back.
    """

    def __init__(self, app: ASGIApp) -> None:
        """Guard the answers of `app`."""
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Answer as the app does, with the headers added."""
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        async def send_guarded(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in SECURITY_HEADERS:
                    headers.setdefault(name, value)
            await send(message)

        await self._app(scope, receive, send_guarded)
