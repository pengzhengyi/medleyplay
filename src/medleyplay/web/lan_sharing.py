"""LAN sharing settings for an admin using the Mac's localhost player."""

from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request
from pydantic import BaseModel, ConfigDict, Field

from medleyplay.application.lan_profiles import MAX_NICKNAME, LanProfile, SharingMode, network_id
from medleyplay.application.lan_sharing import (
    LanSharing,
    ProfileEdit,
    ShareIssue,
    ShareStatus,
    ShareView,
    connection_stamp,
)
from medleyplay.domain.errors import ForbiddenError, NotFoundError
from medleyplay.web.deps import SignedInAccount
from medleyplay.web.devices import visit_of

router = APIRouter(prefix="/api/lan-sharing", tags=["LAN sharing"])
_OPAQUE_ID = r"^[0-9a-f]{64}$"
type _Stamp = Annotated[str, Field(pattern=_OPAQUE_ID)]


class ConnectionOut(BaseModel):
    """The detected address and the keys used to guard an edit."""

    id: str
    stamp: str
    address: str


class SharingOut(BaseModel):
    """The current connection, saved profiles, and actual listener status."""

    current: ConnectionOut | None
    profiles: tuple[LanProfile, ...]
    url: str | None
    issue: ShareIssue | None
    starting: bool

    @classmethod
    def of(cls, view: ShareView) -> "SharingOut":
        """Return the settings without exposing the router's hardware address."""
        current = view.current
        stamp = connection_stamp(current)
        detected = (
            ConnectionOut(id=network_id(current.key), stamp=stamp, address=current.address)
            if current is not None and stamp is not None
            else None
        )
        return cls(
            current=detected,
            profiles=view.profiles,
            url=view.url,
            issue=view.issue,
            starting=view.starting,
        )


class EditIn(BaseModel):
    """The profile choice and the revision and connection shown while editing it."""

    model_config = ConfigDict(extra="forbid")

    nickname: str = Field(max_length=MAX_NICKNAME)
    mode: SharingMode
    revision: int = Field(ge=0)
    observed: _Stamp | None


class StartIn(BaseModel):
    """The current connection shown when the admin chose Start sharing."""

    model_config = ConfigDict(extra="forbid")

    observed: _Stamp


def _local_sharing(request: Request, me: SignedInAccount) -> LanSharing:
    visit = visit_of(request, None)
    if not me.is_admin or not visit.host or visit.address not in {"127.0.0.1", "::1"}:
        message = "Only an admin on localhost can manage LAN sharing."
        raise ForbiddenError(message)
    sharing = getattr(request.app.state, "lan_sharing", None)
    if not isinstance(sharing, LanSharing):
        message = "Managed LAN sharing is not available on this server."
        raise NotFoundError(message)
    return sharing


type _Sharing = Annotated[LanSharing, Depends(_local_sharing)]
type _ProfileId = Annotated[str, Path(pattern=_OPAQUE_ID)]


@router.get("")
async def settings(sharing: _Sharing) -> SharingOut:
    """Return the host's LAN sharing settings."""
    return SharingOut.of(await sharing.view())


@router.get("/status")
async def listener_status(sharing: _Sharing) -> ShareStatus:
    """Return whether the helper is starting or is currently listening."""
    return sharing.status()


@router.put("/profiles/{profile_id}")
async def save(profile_id: _ProfileId, body: EditIn, sharing: _Sharing) -> SharingOut:
    """Remember the current network or edit a network already remembered."""
    edit = ProfileEdit(profile_id, body.nickname, body.mode, body.revision, body.observed)
    return SharingOut.of(await sharing.save(edit))


@router.post("/start")
async def start(body: StartIn, sharing: _Sharing) -> SharingOut:
    """Start sharing on the current connection if its profile permits it."""
    await sharing.start(body.observed)
    return SharingOut.of(await sharing.view())


@router.post("/stop")
async def stop(sharing: _Sharing) -> SharingOut:
    """Stop the listener without changing the saved sharing mode."""
    await sharing.stop()
    return SharingOut.of(await sharing.view())
