"""Throttling repeated failed sign-ins for one username from one client."""

import math
import threading
from collections import deque
from datetime import timedelta
from typing import Final

from medleyplay.application import Clock
from medleyplay.domain.accounts import Username
from medleyplay.domain.errors import SignInThrottledError

MAX_FAILURES: Final = 5
MAX_USERNAME_FAILURES: Final = 50
WINDOW: Final = timedelta(minutes=15)
MAX_TRACKED: Final = 10_000

type _Key = tuple[Username, str | None]
"""A username and the client address it failed from, or None for its failures from any."""


class SignInThrottle:
    """Refuse sign-ins for a username from a client after too many recent failures.

    After `max_failures` failures within `window`, sign-ins for that username from
    that client address are refused until the oldest of them is older than
    `window`. Other clients can still sign in as the username, so failing on
    purpose from one address doesn't lock its owner out. A success clears that
    client's failures. After `max_username_failures` from any clients together,
    the username is refused everywhere, so many addresses can't guess without end.

    At most `max_tracked` username and client pairs are kept: past that, failures
    already over go first, then the pairs that failed earliest. State lives in
    memory, so a restart clears it.
    """

    def __init__(
        self,
        clock: Clock,
        *,
        max_failures: int = MAX_FAILURES,
        max_username_failures: int = MAX_USERNAME_FAILURES,
        window: timedelta = WINDOW,
        max_tracked: int = MAX_TRACKED,
    ) -> None:
        """Create a throttle that reads the time from `clock`."""
        self._clock = clock
        self._max_failures = max_failures
        self._max_username_failures = max_username_failures
        self._window = window.total_seconds()
        self._max_tracked = max_tracked
        self._failures: dict[_Key, deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, username: Username, client: str) -> None:
        """Raise `SignInThrottledError` when `username` failed too often from `client` recently."""
        now = self._clock().timestamp()
        with self._lock:
            limits = (
                (self._recent((username, client), now), self._max_failures),
                (self._recent((username, None), now), self._max_username_failures),
            )
            ends = [
                failures[0] + self._window for failures, most in limits if len(failures) >= most
            ]
        if ends:
            raise SignInThrottledError(max(1, math.ceil(max(ends) - now)))

    def record_failure(self, username: Username, client: str) -> None:
        """Count a failed sign-in for `username` from `client`."""
        now = self._clock().timestamp()
        with self._lock:
            for key in ((username, client), (username, None)):
                failures = self._recent(key, now)
                if not failures:
                    self._make_room(now)
                    self._failures[key] = failures
                failures.append(now)

    def record_success(self, username: Username, client: str) -> None:
        """Forget `username`'s failures from `client`."""
        with self._lock:
            self._failures.pop((username, client), None)

    def _recent(self, key: _Key, now: float) -> deque[float]:
        """Return `key`'s failures within the window, dropping `key` when there are none."""
        failures = self._failures.get(key)
        if failures is None:
            return deque()
        while failures and failures[0] <= now - self._window:
            failures.popleft()
        if not failures:
            del self._failures[key]
        return failures

    def _make_room(self, now: float) -> None:
        """Make room for one more pair: drop failures already over, then the earliest pairs."""
        if len(self._failures) < self._max_tracked:
            return
        for key in list(self._failures):
            self._recent(key, now)
        while len(self._failures) >= self._max_tracked:
            del self._failures[next(iter(self._failures))]
