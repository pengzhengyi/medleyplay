"""Cached answers to the heaviest reads, and the lock their builds take turns on.

A heavy read builds its answer while holding one process-wide lock: SQLite hands
Python's interpreter lock back on every row, so builds side by side slow each other
down far more than taking turns does. Cached answers are kept as JSON and gzip bytes
for as long as the tables their build read stand unchanged; their ETag names the
bytes, so a rebuild that gives the same bytes still answers 304.
"""

import gzip
import hashlib
import threading
from collections.abc import Callable, Hashable, Iterator
from concurrent.futures import Future
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from typing import Final

from fastapi import Request, Response
from pydantic import TypeAdapter

from medleyplay.persistence.revision import Basis, DatabaseRevision

GZIP_LEVEL: Final = 6
NOT_MODIFIED: Final[dict[int | str, dict[str, object]]] = {
    304: {"description": "The request holds the current answer already; nothing is sent."}
}
CACHE_CONTROL: Final = "private, no-cache"

_heavy = threading.Lock()
_holding = threading.local()

type AnswerKey = tuple[Hashable, ...]


class HeavyReadReenteredError(RuntimeError):
    """A heavy read was started while the same thread was building another."""


@contextmanager
def heavy_read() -> Iterator[None]:
    """Hold the heavy-read lock while building an answer, waiting for any build under way.

    A build that starts another heavy read raises at once rather than waiting on itself.
    """
    if getattr(_holding, "held", False):
        message = "A heavy read was started inside another; build it outside the first."
        raise HeavyReadReenteredError(message)
    with _heavy:
        _holding.held = True
        try:
            yield
        finally:
            _holding.held = False


@dataclass(frozen=True)
class CachedAnswer:
    """An answer's bytes, plain and gzipped, the tables they were built from, and their ETag."""

    basis: Basis
    etag: str
    plain: bytes
    gzipped: bytes


class CachedAnswers:
    """One answer per key, built again only once a table its build read changes.

    A key names what the answer depends on beyond the database, such as the Account
    asking. An answer notes the tables its build read at their revisions from before
    the build, so it is never labeled newer than the rows it holds. Its ETag hashes the
    key and the bytes, so it changes only when the answer does, on this server or the
    next.
    """

    def __init__(self, revision: DatabaseRevision) -> None:
        """Keep answers that stand while the tables `revision` counts do."""
        self._revision = revision
        self._lock = threading.Lock()
        self._answers: dict[AnswerKey, CachedAnswer] = {}
        self._building: dict[AnswerKey, Future[CachedAnswer]] = {}

    def get[T](
        self, key: AnswerKey, build: Callable[[], T], adapter: TypeAdapter[T], *, heavy: bool
    ) -> CachedAnswer:
        """Return the answer for `key` that still stands, building it if none is kept.

        A `heavy` build holds the heavy-read lock. A request that finds the answer being
        built waits for that build, outside the lock, and gets the same answer or error;
        if a table it read changed meanwhile, the request builds it again.
        """
        while True:
            with self._lock:
                kept = self._answers.get(key)
                if kept is not None and self._revision.stands(kept.basis):
                    return kept
                pending = self._building.get(key)
                builds = pending is None
                if pending is None:
                    pending = self._building[key] = Future()
            if builds:
                return self._build_for(key, pending, build, adapter, heavy=heavy)
            answer = pending.result()
            if self._revision.stands(answer.basis):
                return answer

    def _build_for[T](
        self,
        key: AnswerKey,
        pending: Future[CachedAnswer],
        build: Callable[[], T],
        adapter: TypeAdapter[T],
        *,
        heavy: bool,
    ) -> CachedAnswer:
        """Build the answer for `key`, keep it unless a newer one is kept, and settle `pending`."""
        try:
            answer = self._build(key, build, adapter, heavy=heavy)
        except BaseException as error:
            with self._lock:
                del self._building[key]
            pending.set_exception(error)
            raise
        with self._lock:
            del self._building[key]
            kept = self._answers.get(key)
            if kept is None or kept.basis.value <= answer.basis.value:
                self._answers[key] = answer
        pending.set_result(answer)
        return answer

    def answer[T](
        self,
        request: Request,
        key: AnswerKey,
        build: Callable[[], T],
        adapter: TypeAdapter[T],
        *,
        heavy: bool,
    ) -> Response:
        """Answer `request` with 304 when it holds the current answer, else with its bytes.

        A 304 for an answer that still stands builds nothing. The bytes are gzipped when
        the request accepts gzip.
        """
        answer = self.get(key, build, adapter, heavy=heavy)
        headers = _headers(answer.etag)
        if _matches(request.headers.get("if-none-match"), answer.etag):
            return Response(status_code=304, headers=headers)
        if _accepts_gzip(request.headers.get("accept-encoding")):
            headers["Content-Encoding"] = "gzip"
            return Response(answer.gzipped, media_type="application/json", headers=headers)
        return Response(answer.plain, media_type="application/json", headers=headers)

    def _build[T](
        self,
        key: AnswerKey,
        build: Callable[[], T],
        adapter: TypeAdapter[T],
        *,
        heavy: bool,
    ) -> CachedAnswer:
        with heavy_read() if heavy else nullcontext():
            # As FastAPI serializes a response model, so the bytes are the same.
            plain, basis = self._revision.read(lambda: adapter.dump_json(build(), by_alias=True))
        return CachedAnswer(basis, _etag(key, plain), plain, gzip.compress(plain, GZIP_LEVEL))


def _etag(key: AnswerKey, plain: bytes) -> str:
    """Return the weak ETag naming the answer `plain` for `key`."""
    named = hashlib.sha256(repr(key).encode())
    named.update(b"\0")
    named.update(plain)
    return f'W/"{named.hexdigest()[:24]}"'


def _headers(etag: str) -> dict[str, str]:
    return {"ETag": etag, "Cache-Control": CACHE_CONTROL, "Vary": "Accept-Encoding"}


def _matches(if_none_match: str | None, etag: str) -> bool:
    """Return whether `If-None-Match` holds `etag`, compared weakly, or is `*`."""
    if if_none_match is None:
        return False
    wanted = etag.removeprefix("W/")
    for tag in if_none_match.split(","):
        held = tag.strip()
        if held == "*" or held.removeprefix("W/") == wanted:
            return True
    return False


def _accepts_gzip(accept_encoding: str | None) -> bool:
    """Return whether `Accept-Encoding` lists gzip without refusing it with `q=0`."""
    for coding in (accept_encoding or "").split(","):
        name, _, parameters = coding.partition(";")
        if name.strip().lower() in {"gzip", "*"}:
            quality = parameters.strip().removeprefix("q=").strip()
            try:
                return not quality or float(quality) > 0
            except ValueError:
                return False
    return False
