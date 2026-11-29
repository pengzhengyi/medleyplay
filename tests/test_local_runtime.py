"""Case aliases on macOS cannot reach around an instance's private controls."""

import sys
from pathlib import Path

import pytest

from medleyplay.local_runtime import LocalControlError, data_access, data_migration, instance_key


@pytest.mark.skipif(sys.platform != "darwin", reason="macOS filesystem spelling")
def test_case_aliases_share_an_instance_and_cannot_open_an_active_migration(tmp_path: Path) -> None:
    source = tmp_path / "Library"
    source.mkdir()
    alias = tmp_path / "LIBRARY"
    if not alias.is_dir():
        pytest.skip("This filesystem distinguishes these directory names.")
    destination = tmp_path / "New"
    assert instance_key(alias) == instance_key(source)

    with data_migration(source, destination):
        destination.mkdir()
        for folder in (alias, tmp_path / "NEW"):
            with pytest.raises(LocalControlError, match="Another operation"), data_access(folder):
                pytest.fail("The writer must exclude access through either spelling")
