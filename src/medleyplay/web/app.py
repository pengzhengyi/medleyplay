"""The FastAPI app: its routers, domain errors as HTTP statuses, and the request checks."""

from collections.abc import Awaitable, Callable, Iterable
from contextlib import AbstractAsyncContextManager
from pathlib import Path
from typing import Final
from urllib.parse import urlsplit

from fastapi import FastAPI, Request, Response, status
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from medleyplay import __version__
from medleyplay.application.lan_sharing import LanSharing
from medleyplay.console_settings import CONFIG_PATH
from medleyplay.domain.errors import (
    BusyError,
    ConflictError,
    ForbiddenError,
    InvalidInputError,
    KeychainUnavailableError,
    MedleyplayError,
    NotFoundError,
    NotSignedInError,
    PluginCallError,
    PluginUnavailableError,
    SignInRefusedError,
    SignInThrottledError,
    TooLargeError,
)
from medleyplay.web import (
    accounts,
    addresses,
    ai,
    album_covers,
    artist_pictures,
    artist_splits,
    artists,
    catalog,
    console_config,
    covers,
    details,
    devices,
    downloads,
    enrichers,
    events,
    image_links,
    image_search,
    jobs,
    lan_sharing,
    libraries,
    linked_accounts,
    links,
    lyrics,
    lyrics_pages,
    missing_details,
    mode,
    playback,
    plugins,
    preferences,
    proxies,
    ratings,
    remote,
    settings,
    shared_names,
    songs,
    split_offers,
    storage,
)
from medleyplay.web.deps import Services
from medleyplay.web.limits import MAX_REQUEST_BODY
from medleyplay.web.pages import CLIENT_DIR, client_app
from medleyplay.web.security_headers import SecurityHeaders

_STATUS_OF: Final[tuple[tuple[type[MedleyplayError], int], ...]] = (
    (InvalidInputError, status.HTTP_422_UNPROCESSABLE_CONTENT),
    (NotFoundError, status.HTTP_404_NOT_FOUND),
    (ConflictError, status.HTTP_409_CONFLICT),
    (TooLargeError, status.HTTP_413_CONTENT_TOO_LARGE),
    (ForbiddenError, status.HTTP_403_FORBIDDEN),
    (NotSignedInError, status.HTTP_401_UNAUTHORIZED),
    (SignInRefusedError, status.HTTP_401_UNAUTHORIZED),
    (SignInThrottledError, status.HTTP_429_TOO_MANY_REQUESTS),
    (BusyError, status.HTTP_429_TOO_MANY_REQUESTS),
    (PluginUnavailableError, status.HTTP_503_SERVICE_UNAVAILABLE),
    (KeychainUnavailableError, status.HTTP_503_SERVICE_UNAVAILABLE),
    (PluginCallError, status.HTTP_502_BAD_GATEWAY),
)
_DETAIL_OF: Final[dict[type[MedleyplayError], str]] = {
    NotSignedInError: "Sign in first.",
    SignInRefusedError: "The username or password is wrong.",
}
_SAFE_METHODS: Final = frozenset({"GET", "HEAD", "OPTIONS"})
PROXIES_PATH: Final = proxies.router.prefix + "/"
AI_PATH: Final = ai.router.prefix

type Lifespan = Callable[[FastAPI], AbstractAsyncContextManager[None]]


ROUTERS: Final = (
    accounts.router,
    addresses.router,
    lan_sharing.router,
    catalog.router,
    console_config.router,
    downloads.router,
    downloads.under_way_router,
    plugins.router,
    jobs.router,
    libraries.router,
    playback.router,
    linked_accounts.router,
    proxies.router,
    ai.router,
    links.router,
    events.router,
    settings.router,
    preferences.router,
    ratings.router,
    artists.router,
    artists.artists_router,
    artist_pictures.router,
    artist_pictures.photos_router,
    artist_splits.router,
    shared_names.router,
    album_covers.router,
    image_links.router,
    image_search.router,
    lyrics.router,
    lyrics_pages.album_router,
    lyrics_pages.artist_router,
    mode.router,
    details.router,
    details.names_router,
    missing_details.router,
    songs.router,
    split_offers.router,
    covers.router,
    enrichers.router,
    storage.router,
    devices.router,
    remote.router,
)
"""The API's routers, each included in the app."""


def create_app(
    services: Services | None,
    allowed_hosts: Iterable[str],
    *,
    lifespan: Lifespan | None = None,
    client_dir: Path = CLIENT_DIR,
    lan: LanSharing | None = None,
) -> FastAPI:
    """Return the app serving `services`, answering only requests addressed to `allowed_hosts`.

    The web client built into `client_dir` is served at every path outside `/api`.

    Checking the Host header blocks DNS rebinding; checking the device admits
    only those the household let in; checking a state-changing request's Origin
    against its Host blocks other sites' pages from using a signed-in browser.
    Every answer refuses to be framed by another site's page, and a body is at most
    `MAX_REQUEST_BODY` unless its route reads its own. FastAPI answers a body over
    the limit, and an unhandled error, outside the app's middleware, so those two
    answers go without the security headers; they carry no page to frame.
    """
    hosts = tuple(allowed_hosts)
    app = FastAPI(
        title="medleyplay",
        version=__version__,
        lifespan=lifespan,
        max_body_size=MAX_REQUEST_BODY,
    )
    app.state.services = services
    app.state.allowed_hosts = hosts
    if lan is not None:
        set_lan_sharing(app, lan)
    for router in ROUTERS:
        app.include_router(router)
    app.mount("/", client_app(client_dir))
    app.add_exception_handler(RequestValidationError, _handle_invalid_request)  # type: ignore[arg-type] # Starlette types handlers for any Exception
    app.add_exception_handler(MedleyplayError, _handle_domain_error)  # type: ignore[arg-type] # Starlette types handlers for any Exception
    # The last added runs first: the security headers go on every answer, the Host check's
    # included; then the device check, then the Origin check.
    app.middleware("http")(_refuse_cross_origin_writes)
    app.middleware("http")(devices.admit_devices)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(hosts))
    app.add_middleware(SecurityHeaders)
    return app


def set_lan_sharing(app: FastAPI, lan: LanSharing) -> None:
    """Expose the active LAN sharing policy to the API."""
    app.state.share_address = lan.address
    app.state.lan_sharing = lan


def _handle_domain_error(_: Request, error: MedleyplayError) -> JSONResponse:
    code = next(code for kind, code in _STATUS_OF if isinstance(error, kind))
    detail = _DETAIL_OF.get(type(error), str(error))
    headers = (
        {"Retry-After": str(error.retry_after_seconds)}
        if isinstance(error, SignInThrottledError)
        else None
    )
    body = {"detail": detail} if error.code is None else {"detail": detail, "code": error.code}
    return JSONResponse(body, status_code=code, headers=headers)


async def _handle_invalid_request(request: Request, error: RequestValidationError) -> Response:
    """Answer 422 as FastAPI does, except for a proxy or an AI provider: their bodies hold secrets.

    FastAPI echoes the input of each error, which for a body that is missing a key
    is the whole body.
    """
    if request.url.path.startswith(PROXIES_PATH):
        detail = 'The body must be JSON like {"url": "socks5h://127.0.0.1:7890"}.'
        return JSONResponse({"detail": detail}, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)
    if request.url.path.startswith(f"{CONFIG_PATH}/"):
        detail = "Use a supported console key, a valid value, and the revision you read."
        return JSONResponse({"detail": detail}, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)
    if (
        request.url.path.startswith(AI_PATH)
        or request.url.path == image_search.router.prefix + "/key"
    ):
        return JSONResponse(
            {"detail": _ai_body_like(request.url.path)},
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )
    return await request_validation_exception_handler(request, error)


def _ai_body_like(path: str) -> str:
    if path.endswith("/key"):
        return 'The body must be JSON like {"key": "…"}.'
    if path.endswith("/model"):
        return 'The body must be JSON like {"model": "deepseek-flash"}.'
    if path.endswith("/order"):
        return 'The body must be JSON like {"ids": ["…", "…"]}, naming every provider once.'
    return (
        'The body must be JSON like {"base_url": "https://api.deepseek.com", '
        '"model": "deepseek-flash", "key": "…"}, with a key only for a provider that needs one.'
    )


async def _refuse_cross_origin_writes(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    origin = request.headers.get("origin")
    if request.method in _SAFE_METHODS or origin is None:
        return await call_next(request)
    if urlsplit(origin).netloc != request.headers.get("host"):
        return JSONResponse(
            {"detail": "Cross-site requests are refused."},
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return await call_next(request)
