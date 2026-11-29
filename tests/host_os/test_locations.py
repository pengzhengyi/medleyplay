"""The server finds its folders the same way on every system."""

import sys
from pathlib import Path

from medleyplay.host_os.locations import canonical_folder, spelling_key, user_home


def test_the_home_folder_exists() -> None:
    assert user_home().is_dir()


def test_a_folder_not_yet_created_keeps_its_name_under_the_resolved_parent(tmp_path: Path) -> None:
    wanted = tmp_path / "Music" / "medleyplay"

    found = canonical_folder(wanted)

    assert found == tmp_path.resolve() / "Music" / "medleyplay"


def test_an_existing_folder_resolves_to_itself(tmp_path: Path) -> None:
    assert canonical_folder(tmp_path / ".") == tmp_path.resolve()


def test_two_spellings_share_a_key_where_the_file_system_ignores_case(tmp_path: Path) -> None:
    ignores_case = sys.platform in {"darwin", "win32"}

    same = spelling_key(tmp_path / "Music") == spelling_key(tmp_path / "MUSIC")

    assert same is ignores_case
