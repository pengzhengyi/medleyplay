"""Case aliases on macOS cannot reach around an instance's private controls."""

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from shutil import rmtree

import pytest

from medleyplay import local_runtime
from medleyplay.local_runtime import (
    LiveNameInUseError,
    LocalControlError,
    allocate_server_id,
    data_access,
    data_migration,
    hold_live_name,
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


def test_live_name_cannot_be_reused_until_its_owner_releases_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(local_runtime, "_id_state_folder", lambda: tmp_path / "state")

    with (
        hold_live_name("Studio"),
        pytest.raises(LiveNameInUseError, match="'studio'"),
        hold_live_name("studio"),
    ):
        pytest.fail("The first run still owns the normalized name")

    with hold_live_name("studio"):
        assert (tmp_path / "state" / "live-names" / "studio").is_file()


def test_a_crashed_server_leaves_its_live_name_available(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    state = tmp_path / "state"
    monkeypatch.setattr(local_runtime, "_id_state_folder", lambda: state)
    script = """
import os
import sys
from pathlib import Path
from medleyplay import local_runtime
local_runtime._id_state_folder = lambda: Path(sys.argv[1])
with local_runtime.hold_live_name("studio"):
    os._exit(17)
"""
    crashed = subprocess.run(  # noqa: S603 -- launches the test interpreter with fixed code
        [sys.executable, "-c", script, str(state)], check=False, timeout=15
    )
    assert crashed.returncode == 17

    with hold_live_name("studio"):
        assert (state / "live-names" / "studio").is_file()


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
