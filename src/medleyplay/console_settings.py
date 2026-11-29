"""Define the non-secret live settings exposed by the private management console."""

from enum import StrEnum
from typing import Final

from pydantic import BaseModel, ConfigDict, Field

from medleyplay.application.settings import MAX_ALBUM_MINUTES
from medleyplay.domain.errors import InvalidInputError
from medleyplay.domain.mode import ModeSetting
from medleyplay.domain.settings import SplitAlbums

CONFIG_PATH: Final = "/api/_console/config"
type LiveValue = int | str | None


class LiveKey(StrEnum):
    """Name one setting that can be read or changed through the local console."""

    MODE = "live.mode"
    STORAGE_LIMIT = "live.storage_limit"
    ALBUM_MINUTES = "live.album_minutes"
    SPLIT_ALBUMS = "live.split_albums"

    @property
    def allowed(self) -> str:
        """Describe the values or units used at the prompt."""
        match self:
            case LiveKey.MODE:
                return " | ".join(ModeSetting)
            case LiveKey.SPLIT_ALBUMS:
                return " | ".join(SplitAlbums)
            case LiveKey.STORAGE_LIMIT:
                return "non-negative bytes or none"
            case LiveKey.ALBUM_MINUTES:
                return f"1 to {MAX_ALBUM_MINUTES} minutes or none"

    def parse(self, text: str) -> LiveValue:
        """Parse a prompt value, without including the user's input in an error."""
        cleaned = text.strip().lower()
        value: LiveValue = cleaned
        if self in {LiveKey.STORAGE_LIMIT, LiveKey.ALBUM_MINUTES}:
            if value == "none":
                value = None
            elif cleaned.isascii() and cleaned.isdecimal():
                try:
                    value = int(cleaned)
                except ValueError:
                    raise self._invalid() from None
        return self.validate_value(value)

    def validate_value(self, value: LiveValue) -> LiveValue:
        """Check that a wire value has the right type and belongs to this key."""
        match self:
            case LiveKey.MODE:
                valid = value in tuple(ModeSetting)
            case LiveKey.SPLIT_ALBUMS:
                valid = value in tuple(SplitAlbums)
            case LiveKey.STORAGE_LIMIT:
                valid = value is None or (type(value) is int and value >= 0)
            case LiveKey.ALBUM_MINUTES:
                valid = value is None or (type(value) is int and 1 <= value <= MAX_ALBUM_MINUTES)
        if not valid:
            raise self._invalid()
        return value

    def _invalid(self) -> InvalidInputError:
        return InvalidInputError(f"{self}: use {self.allowed}.")


class LiveSetting(BaseModel):
    """Report one safe value with the server's default and write revision."""

    model_config = ConfigDict(frozen=True, strict=True)

    value: LiveValue
    default: LiveValue
    revision: int = Field(ge=0)


class LiveEdit(BaseModel):
    """Change one value at the revision the operator reviewed."""

    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)

    value: LiveValue
    revision: int = Field(ge=0)
