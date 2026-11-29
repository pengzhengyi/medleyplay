"""Project and update allowed settings through the private console only."""

from dataclasses import replace

from fastapi import APIRouter, Depends, HTTPException, Request

from medleyplay.console_settings import CONFIG_PATH, LiveEdit, LiveKey, LiveSetting, LiveValue
from medleyplay.domain.errors import ConflictError, ForbiddenError, InvalidInputError
from medleyplay.domain.mode import ModeSetting, ModeSettings
from medleyplay.domain.settings import Settings, SplitAlbums
from medleyplay.web.console_ingress import console_peer
from medleyplay.web.deps import ModeDep, SettingsDep, SignedInAccount


def _require_private(request: Request) -> None:
    if not console_peer(request):
        raise HTTPException(404)


router = APIRouter(
    prefix=CONFIG_PATH, include_in_schema=False, dependencies=[Depends(_require_private)]
)


@router.get("")
def get_live_config(
    _: SignedInAccount, mode: ModeDep, settings: SettingsDep
) -> dict[LiveKey, LiveSetting]:
    """Return only console settings, not the full application documents."""
    mode_now = mode.settings()
    current = settings.get()
    return {
        LiveKey.MODE: _mode_setting(mode_now),
        **{key: _setting(key, current) for key in LiveKey if key is not LiveKey.MODE},
    }


@router.put("/{key}")
def put_live_config(
    key: LiveKey, body: LiveEdit, caller: SignedInAccount, mode: ModeDep, settings: SettingsDep
) -> LiveSetting:
    """Update one setting as an Account admin without replacing unrelated values."""
    if not caller.is_admin:
        message = "Only an admin can change the settings."
        raise ForbiddenError(message)
    value = key.validate_value(body.value)
    if key is LiveKey.MODE:
        if not isinstance(value, str):
            message = "A Mode setting is required."
            raise InvalidInputError(message)
        return _mode_setting(mode.put_setting(caller, ModeSetting(value), body.revision))
    current = settings.get()
    if current.revision != body.revision:
        message = f"The settings were saved since revision {body.revision}; read them again."
        raise ConflictError(message)
    changed = _changed_settings(current, key, value)
    return _setting(key, settings.put(caller, changed))


def _mode_setting(mode: ModeSettings) -> LiveSetting:
    return LiveSetting(
        value=mode.setting.value, default=ModeSettings().setting.value, revision=mode.revision
    )


def _setting(key: LiveKey, settings: Settings) -> LiveSetting:
    defaults = Settings()
    match key:
        case LiveKey.STORAGE_LIMIT:
            value, default = settings.storage_limit, defaults.storage_limit
        case LiveKey.ALBUM_MINUTES:
            value, default = settings.album_minutes, defaults.album_minutes
        case LiveKey.SPLIT_ALBUMS:
            return LiveSetting(
                value=settings.split_albums.value,
                default=defaults.split_albums.value,
                revision=settings.revision,
            )
        case LiveKey.MODE:
            message = "Mode does not use household settings."
            raise ValueError(message)
    return LiveSetting(value=value, default=default, revision=settings.revision)


def _changed_settings(settings: Settings, key: LiveKey, value: LiveValue) -> Settings:
    match key, value:
        case LiveKey.STORAGE_LIMIT, int() | None:
            return replace(settings, storage_limit=value)
        case LiveKey.ALBUM_MINUTES, int() | None:
            return replace(settings, album_minutes=value)
        case LiveKey.SPLIT_ALBUMS, str():
            return replace(settings, split_albums=SplitAlbums(value))
        case _:
            message = "The key and value do not describe a supported household setting."
            raise InvalidInputError(message)
