"""A process's peak memory is measured in bytes on every system."""

from medleyplay.host_os.memory import peak_memory


def test_the_peak_is_at_least_what_the_process_holds_now() -> None:
    block = b"\x01" * (64 << 20)

    peak = peak_memory()

    assert len(block) == 64 << 20
    assert peak >= 64 << 20


def test_the_peak_does_not_fall_when_memory_is_freed() -> None:
    block = b"\x01" * (64 << 20)
    held = peak_memory()
    del block

    after = peak_memory()

    assert after >= held
