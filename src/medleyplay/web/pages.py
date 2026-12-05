"""Serving the web client: its page at every path outside `/api`, and its hashed assets.

`npm run build` in `web/` writes the client into the `client` folder beside this
module, so the package carries it. Its files are sent gzipped to a browser that
accepts gzip; a browser keeps each asset for a year, so each is compressed about
once per browser per build.
"""

import os
from pathlib import Path, PurePosixPath
from typing import Final, override

from fastapi import status
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.middleware.gzip import GZipMiddleware
from starlette.responses import Response
from starlette.staticfiles import NotModifiedResponse, StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

from medleyplay.web.cached import GZIP_LEVEL

CLIENT_DIR: Final = Path(__file__).parent / "client"
NOT_BUILT: Final = """<!doctype html>
<title>medleyplay</title>
<p>The web client isn't built. Run <code>npm ci &amp;&amp; npm run build</code> in
<code>web/</code>, then restart the server. The API is at <a href="/docs">/docs</a>.</p>
"""
_PAGE: Final = "index.html"
_ASSETS: Final = "assets/"

# The type of each kind of file the build writes. Python reads the system's own table,
# which on Windows comes from the registry and may call a script plain text, which a
# browser then refuses to run.
_TYPES: Final = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/vnd.microsoft.icon",
    ".txt": "text/plain",
}


class ClientFiles(StaticFiles):
    """The client's files; any other path outside `/api` answers the page.

    A view's address is all in its `#` fragment, so a missing path naming a file, as
    `/favicon.ico` does, is a 404 rather than the page. The page is revalidated on
    every load, so a new build shows at once; the assets' names change with their
    content, so a browser keeps them for good.
    """

    def __init__(self, directory: Path) -> None:
        """Serve the client built into `directory`."""
        super().__init__(directory=directory, html=True)

    @override
    def file_response(
        self,
        full_path: str | os.PathLike[str],
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = status.HTTP_200_OK,
    ) -> Response:
        kind = _TYPES.get(Path(full_path).suffix.lower())
        response = FileResponse(
            full_path, status_code=status_code, stat_result=stat_result, media_type=kind
        )
        if self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response

    @override
    async def get_response(self, path: str, scope: Scope) -> Response:
        # Starlette joins the path with the system's separator; compare its URL form.
        url = path.replace(os.sep, "/")
        if _is_api(url):
            return _no_route()
        try:
            response = await super().get_response(path, scope)
        except HTTPException as error:
            # A missing asset or file stays missing; any other path is a view of the page.
            if error.status_code != status.HTTP_404_NOT_FOUND or _names_a_file(url):
                raise
            response = await super().get_response(_PAGE, scope)
        # A 304 sets the headers the browser keeps, so it says "for good" too.
        kept = (status.HTTP_200_OK, status.HTTP_206_PARTIAL_CONTENT, status.HTTP_304_NOT_MODIFIED)
        if url.startswith(_ASSETS) and response.status_code in kept:
            response.headers["cache-control"] = "public, max-age=31536000, immutable"
        else:
            response.headers["cache-control"] = "no-cache"
        return response


def client_app(directory: Path) -> ASGIApp:
    """Return what serves the client in `directory`, or a page saying how to build it."""
    if (directory / _PAGE).is_file():
        # Only the client's files: the API's large answers are gzipped already, and
        # audio, covers, and the event stream must not be.
        return GZipMiddleware(ClientFiles(directory), compresslevel=GZIP_LEVEL)
    return _not_built


async def _not_built(scope: Scope, receive: Receive, send: Send) -> None:
    path = str(scope["path"]).removeprefix("/")
    response = _no_route() if _is_api(path) else HTMLResponse(NOT_BUILT)
    await response(scope, receive, send)


def _names_a_file(url: str) -> bool:
    return url.startswith(_ASSETS) or PurePosixPath(url).suffix != ""


def _is_api(path: str) -> bool:
    # An API path no route matched is the API's own 404, never the page.
    return path == "api" or path.startswith("api/")


def _no_route() -> Response:
    return JSONResponse({"detail": "Not Found"}, status_code=status.HTTP_404_NOT_FOUND)
