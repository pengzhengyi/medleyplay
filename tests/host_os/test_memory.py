"""A process's peak memory is measured in bytes on every system."""

import subprocess  # nosec B404 -- the test starts its own interpreter
import sys

_MEASURE = """
from medleyplay.host_os.memory import peak_memory
before = peak_memory()
block = b"\\x01" * (64 << 20)
print(before, peak_memory())
"""


def test_the_peak_grows_by_at_least_what_the_process_fills() -> None:
    measured = subprocess.run(  # noqa: S603  # nosec B603 -- this interpreter, a fixed script
        [sys.executable, "-c", _MEASURE], capture_output=True, text=True, check=True
    )

    before, after = map(int, measured.stdout.split())

    assert before > 0
    assert after - before >= 48 << 20
