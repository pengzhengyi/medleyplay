"""Remember LAN sharing choices by network, independently of Internet Mode."""

import hashlib
from dataclasses import dataclass
from enum import StrEnum
from typing import Final

from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.orm import Session, sessionmaker

from medleyplay.domain.errors import ConflictError, InvalidInputError
from medleyplay.domain.mode import NetworkKey
from medleyplay.persistence.schema import LanProfileRow

MAX_NICKNAME: Final = 64


class SharingMode(StrEnum):
    """Whether a remembered network permits sharing and when it starts."""

    OFF = "off"
    MANUAL = "manual"
    AUTO = "auto"


@dataclass(frozen=True)
class LanProfile:
    """A network's nickname and sharing mode at the revision read."""

    id: str
    nickname: str
    mode: SharingMode
    revision: int


def network_id(key: NetworkKey) -> str:
    """Identify a network in the API without sending its router address."""
    return hashlib.sha256(f"{key.router}\n{key.subnet}".encode()).hexdigest()


class LanProfiles:
    """Save household sharing choices without changing device or Internet Mode settings."""

    def __init__(self, units: sessionmaker[Session]) -> None:
        """Use the household's database for its remembered networks."""
        self._units = units

    def list(self) -> tuple[LanProfile, ...]:
        """Return remembered networks, ordered by nickname."""
        with self._units() as db:
            return tuple(
                _profile(row)
                for row in db.scalars(select(LanProfileRow).order_by(LanProfileRow.nickname))
            )

    def get(self, profile_id: str) -> LanProfile | None:
        """Return the saved choice, if this network was remembered."""
        with self._units() as db:
            row = db.get(LanProfileRow, profile_id)
            return _profile(row) if row is not None else None

    def save(self, profile_id: str, nickname: str, mode: SharingMode, revision: int) -> LanProfile:
        """Remember a network at revision zero or edit it at the revision read."""
        nickname = nickname.strip()
        if not 1 <= len(nickname) <= MAX_NICKNAME:
            message = f"A network nickname must be 1 to {MAX_NICKNAME} characters."
            raise InvalidInputError(message)
        if not nickname.isprintable():
            message = "A network nickname cannot contain line breaks or control characters."
            raise InvalidInputError(message)
        values = {"nickname": nickname, "mode": mode.value, "revision": revision + 1}
        statement = (
            insert(LanProfileRow).values(id=profile_id, **values).on_conflict_do_nothing()
            if revision == 0
            else update(LanProfileRow)
            .where(LanProfileRow.id == profile_id, LanProfileRow.revision == revision)
            .values(**values)
        )
        with self._units.begin() as db:
            if db.connection().execute(statement).rowcount != 1:
                message = "This sharing profile changed. Read the network settings and try again."
                raise ConflictError(message)
        return LanProfile(profile_id, nickname, mode, revision + 1)


def _profile(row: LanProfileRow) -> LanProfile:
    return LanProfile(row.id, row.nickname, SharingMode(row.mode), row.revision)
