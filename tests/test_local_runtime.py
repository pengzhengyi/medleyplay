"""Case aliases on macOS cannot reach around an instance's private controls."""

import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from shutil import rmtree

import pytest

from medleyplay import local_runtime
from medleyplay.local_runtime import (
    LocalControlError,
    allocate_server_id,
    data_access,
    data_migration,
    instance_key,
)


def test_ids_continue_incrementing_after_the_system_clears_its_runtime_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime = tmp_path / "runtime"
    state = tmp_path / "state" / "medleyplay"
    runtime.mkdir()
    monkeypatch.setattr(local_runtime, "_ROOT", runtime)
    monkeypatch.setattr(local_runtime, "_id_state_folder", lambda: state)

    assert (allocate_server_id(), allocate_server_id()) == (1, 2)

    rmtree(runtime)
    runtime.mkdir()

    assert allocate_server_id() == 3


def test_concurrent_server_starts_each_reserve_a_distinct_id(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_runtime, "_id_state_folder", lambda: tmp_path / "state")

    with ThreadPoolExecutor(max_workers=4) as starters:
        identifiers = [starters.submit(allocate_server_id) for _ in range(8)]

    assert sorted(identifier.result() for identifier in identifiers) == list(range(1, 9))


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
