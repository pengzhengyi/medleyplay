"""Choose a Share helper for a macOS launch, profile, or service."""

from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Final

import typer

from medleyplay.host_os import locations
from medleyplay.local_runtime import LocalControlError, canonical_folder

_RECOMMENDED: Final = "Applications/Medleyplay Share.app"
Shareable = Annotated[
    bool,
    typer.Option(
        "--shareable",
        help=(
            f"Prepare LAN sharing on macOS with the saved helper or ~/{_RECOMMENDED}. "
            "A network set to Auto may start sharing at launch."
        ),
    ),
]
SaveShareable = Annotated[
    bool,
    typer.Option(
        "--shareable",
        help=(
            f"Save the Share helper for future Mac launches. Use ~/{_RECOMMENDED} if none is saved."
        ),
    ),
]
ServiceShareable = Annotated[
    bool,
    typer.Option(
        "--shareable", help=f"Record the recommended helper for this service: ~/{_RECOMMENDED}."
    ),
]
ShareHelper = Annotated[
    Path | None,
    typer.Option(help="Use a signed macOS Share app instead of the saved or recommended location."),
]
LegacyShareApp = Annotated[Path | None, typer.Option("--share-app", hidden=True)]


@dataclass(frozen=True)
class ShareOptions:
    """Resolve the helper chosen by CLI flags and saved launch settings."""

    shareable: bool
    helper: Path | None
    legacy_app: Path | None

    def select(
        self, platform: str, saved: str | None = None, *, forget: bool = False
    ) -> Path | None:
        """Return the chosen bundle path without checking its signature or starting it."""
        if self.shareable:
            require_mac_sharing(platform)
        custom = _absolute(self.helper)
        legacy = _absolute(self.legacy_app)
        if custom is not None and legacy is not None and custom != legacy:
            message = "--share-helper and --share-app name different helpers. Choose one path."
            raise LocalControlError(message)
        selected = custom if custom is not None else legacy
        if forget:
            if self.shareable or selected is not None:
                message = "Use --forget-share-helper without --shareable or --share-helper."
                raise LocalControlError(message)
            return None
        if selected is not None:
            return selected
        if saved is not None:
            return Path(saved)
        return _absolute(locations.user_home() / _RECOMMENDED) if self.shareable else None


def _absolute(path: Path | None) -> Path | None:
    if path is None:
        return None
    try:
        expanded = path.expanduser()
    except RuntimeError as error:
        message = f"Cannot expand the Share helper path {str(path)!r}. Use an absolute path or ~/."
        raise LocalControlError(message) from error
    return canonical_folder(expanded)


def require_mac_sharing(platform: str) -> None:
    """Refuse a command that needs the macOS Share helper on another platform."""
    if platform != "darwin":
        message = "LAN sharing is available only on macOS."
        raise LocalControlError(message)
