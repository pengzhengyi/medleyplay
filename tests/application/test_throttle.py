"""Throttling failed sign-ins."""

from datetime import timedelta

import pytest

from medleyplay.application.throttle import SignInThrottle
from medleyplay.domain.accounts import Username
from medleyplay.domain.errors import SignInThrottledError
from tests.support.fakes import FakeClock

ALICE = Username("alice")
PHONE = "192.168.1.20"
LAPTOP = "192.168.1.21"
TABLET = "192.168.1.22"


def _throttle_after_failures(clock: FakeClock, failures: int) -> SignInThrottle:
    """Return a throttle (5 failures in 15 minutes) that saw `failures` by Alice on the phone."""
    throttle = SignInThrottle(clock)
    _fail(throttle, failures, PHONE)
    return throttle


def _fail(throttle: SignInThrottle, failures: int, client: str) -> None:
    """Count `failures` failed sign-ins as Alice from `client`."""
    for _ in range(failures):
        throttle.record_failure(ALICE, client)


def test_four_recent_failures_still_allow_a_sign_in(clock: FakeClock) -> None:
    throttle = _throttle_after_failures(clock, 4)

    throttle.check(ALICE, PHONE)


def test_the_fifth_recent_failure_refuses_sign_ins_for_the_rest_of_the_window(
    clock: FakeClock,
) -> None:
    throttle = _throttle_after_failures(clock, 5)
    clock.advance(timedelta(minutes=5))

    with pytest.raises(SignInThrottledError) as refused:
        throttle.check(ALICE, PHONE)

    assert refused.value.retry_after_seconds == 10 * 60


def test_failures_older_than_the_window_no_longer_count(clock: FakeClock) -> None:
    throttle = _throttle_after_failures(clock, 5)
    clock.advance(timedelta(minutes=15))

    throttle.check(ALICE, PHONE)


def test_a_success_clears_the_failures(clock: FakeClock) -> None:
    throttle = _throttle_after_failures(clock, 4)

    throttle.record_success(ALICE, PHONE)
    throttle.record_failure(ALICE, PHONE)

    throttle.check(ALICE, PHONE)


def test_one_usernames_failures_do_not_throttle_another(clock: FakeClock) -> None:
    throttle = _throttle_after_failures(clock, 5)

    throttle.check(Username("bob"), PHONE)


def test_failures_from_one_client_leave_the_username_open_to_another(clock: FakeClock) -> None:
    throttle = _throttle_after_failures(clock, 5)

    throttle.check(ALICE, LAPTOP)


def test_fifty_recent_failures_from_any_clients_refuse_the_username_everywhere(
    clock: FakeClock,
) -> None:
    throttle = SignInThrottle(clock)
    for host in range(10):
        _fail(throttle, 5, f"192.168.1.{100 + host}")

    with pytest.raises(SignInThrottledError):
        throttle.check(ALICE, TABLET)


def test_forty_nine_recent_failures_from_other_clients_leave_the_username_open(
    clock: FakeClock,
) -> None:
    throttle = SignInThrottle(clock)
    for host in range(10):
        _fail(throttle, 5 if host else 4, f"192.168.1.{100 + host}")

    throttle.check(ALICE, TABLET)


def test_past_its_limit_the_throttle_forgets_the_client_that_failed_first(
    clock: FakeClock,
) -> None:
    throttle = SignInThrottle(clock, max_tracked=3)  # two clients, and Alice from any
    for client in (PHONE, LAPTOP, TABLET):
        _fail(throttle, 5, client)

    throttle.check(ALICE, PHONE)
    with pytest.raises(SignInThrottledError):
        throttle.check(ALICE, LAPTOP)


def test_past_its_limit_the_throttle_forgets_failures_already_over_before_recent_ones(
    clock: FakeClock,
) -> None:
    throttle = SignInThrottle(clock, max_tracked=3)  # two clients, and Alice from any
    _fail(throttle, 5, LAPTOP)
    _fail(throttle, 5, PHONE)
    clock.advance(timedelta(minutes=10))
    _fail(throttle, 5, LAPTOP)
    clock.advance(timedelta(minutes=6))

    _fail(throttle, 5, TABLET)

    with pytest.raises(SignInThrottledError):
        throttle.check(ALICE, LAPTOP)
