from ipaddress import IPv4Network

import pytest
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.application.lan_profiles import LanProfiles, SharingMode, network_id
from medleyplay.domain.errors import ConflictError, InvalidInputError
from medleyplay.domain.mode import NetworkKey

HOME = network_id(NetworkKey("02:00:00:00:00:01", IPv4Network("192.168.10.0/24")))
WORK = network_id(NetworkKey("02:00:00:00:00:02", IPv4Network("192.168.10.0/24")))


def test_remembered_networks_keep_separate_names_and_modes(units: sessionmaker[Session]) -> None:
    profiles = LanProfiles(units)

    home = profiles.save(HOME, " Home ", SharingMode.AUTO, revision=0)
    work = profiles.save(WORK, "Office", SharingMode.OFF, revision=0)
    renamed = profiles.save(WORK, "Studio", SharingMode.MANUAL, revision=work.revision)

    restored = LanProfiles(units)
    assert restored.get(HOME) == home
    assert home.nickname == "Home"
    assert renamed.nickname == "Studio"
    assert renamed.mode is SharingMode.MANUAL
    assert set(restored.list()) == {home, renamed}


def test_a_stale_edit_cannot_reenable_sharing(units: sessionmaker[Session]) -> None:
    profiles = LanProfiles(units)
    home = profiles.save(HOME, "Home", SharingMode.AUTO, revision=0)
    off = profiles.save(HOME, "Home", SharingMode.OFF, revision=home.revision)

    with pytest.raises(ConflictError):
        profiles.save(HOME, "Home", SharingMode.AUTO, revision=home.revision)

    assert profiles.get(HOME) == off


def test_a_blank_nickname_cannot_remember_a_network(units: sessionmaker[Session]) -> None:
    profiles = LanProfiles(units)

    with pytest.raises(InvalidInputError):
        profiles.save(HOME, " \t ", SharingMode.AUTO, revision=0)

    assert profiles.list() == ()
