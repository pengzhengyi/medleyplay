"""Verify the console separates human-readable storage from the wire representation."""

import pytest
from rich.text import Text

from medleyplay.console_presentation import print_storage


def test_storage_panel_distinguishes_free_space_from_managed_and_pending_usage(
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("COLUMNS", "100")

    print_storage(
        {
            "downloads": 2 * 1000**3,
            "cache": 1000**2,
            "reserved": 0,
            "free": 7 * 1000**3,
            "disk_size": 10 * 1000**3,
            "limit": None,
        }
    )

    lines = Text.from_ansi(capsys.readouterr().out).plain.splitlines()
    assert any("Downloads" in line and "2.0 GB" in line for line in lines)
    assert any("Free on disk" in line and "7.0 GB" in line for line in lines)
    assert any("Reserved (pending)" in line and "0 bytes" in line for line in lines)
    assert any("Download and cache limit: None" in line for line in lines)
