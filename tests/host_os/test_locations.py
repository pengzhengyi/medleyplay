"""The server finds its folders the same way on every system."""

import sys
from pathlib import Path

import pytest

from medleyplay.host_os.locations import (
    canonical_folder,
    names_a_stream,
    runtime_prefix,
    runtime_root,
    spelling_key,
    user_home,
)


def test_the_home_folder_exists() -> None:
    assert user_home().is_dir()


def test_a_folder_not_yet_created_keeps_its_name_under_the_resolved_parent(tmp_path: Path) -> None:
    wanted = tmp_path / "Music" / "medleyplay"

    found = canonical_folder(wanted)

    assert found == tmp_path.resolve() / "Music" / "medleyplay"


def test_an_existing_folder_resolves_to_itself(tmp_path: Path) -> None:
    assert canonical_folder(tmp_path / ".") == tmp_path.resolve()


def test_two_cases_share_a_key_on_macos_and_windows_but_not_on_linux(tmp_path: Path) -> None:
    folds_case = sys.platform in {"darwin", "win32"}

    same = spelling_key(tmp_path / "Music") == spelling_key(tmp_path / "MUSIC")

    assert same is folds_case


def test_two_unicode_forms_share_a_key_on_macos_alone(tmp_path: Path) -> None:
    composed, decomposed = tmp_path / "Caf\u00e9", tmp_path / "Cafe\u0301"

    same = spelling_key(composed) == spelling_key(decomposed)

    assert same is (sys.platform == "darwin")


@pytest.mark.windows_only
def test_on_windows_runtime_folders_sit_in_local_application_data_beside_the_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOCALAPPDATA", "C:\\Users\\alice\\AppData\\Local")

    assert (runtime_root(), runtime_prefix()) == (
        Path("C:/Users/alice/AppData/Local/medleyplay/run"),
        "medleyplay-",
    )


def test_runtime_folders_are_named_for_this_account_under_the_runtime_root() -> None:
    root, prefix = runtime_root(), runtime_prefix()

    assert root.is_absolute()
    assert prefix.startswith("medleyplay-")


@pytest.mark.posix_only
def test_a_colon_on_posix_is_part_of_a_name() -> None:
    assert not names_a_stream(Path("/Music/Live: 1999"))


@pytest.mark.windows_only
def test_a_colon_after_the_drive_on_windows_names_a_stream() -> None:
    assert (names_a_stream(Path(r"C:\Music\Live: 1999")), names_a_stream(Path(r"C:\Music"))) == (
        True,
        False,
    )
