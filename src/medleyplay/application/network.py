"""The network the server is on, read from macOS's own commands.

The network is the first physical network service, in the service order, that
has a router; a VPN, a bridge, or a virtual interface never counts. It is known
by its subnet and its router's hardware address. Each reader is a pure function
of a command's output, so the tests read recorded output; `run_command` runs
them, each in the C locale with a short timeout.
"""

# cspell:ignore getinfo listnetworkserviceorder networksetup utun vmenet

import os
import re
import subprocess  # nosec B404 -- runs fixed system commands, never a shell
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from ipaddress import AddressValueError, IPv4Address, IPv4Network, NetmaskValueError
from typing import Final

from medleyplay.domain.errors import ConflictError
from medleyplay.domain.mode import UNREAD, Network, NetworkKey, NetworkKind, Unread

COMMAND_TIMEOUT: Final = 3.0
"""Seconds a command may take before it counts as failed."""
VIRTUAL_DEVICES: Final = ("utun", "bridge", "vmenet", "docker", "lo")

Commands = Callable[[Sequence[str]], str | None]
"""Run a command and answer its output, or `None` when it failed or timed out."""

_SERVICE = re.compile(
    r"^\((?P<order>\d+|\*)\) (?P<name>.+)\n"
    r"\(Hardware Port: (?P<port>[^,]*), Device: (?P<device>[^)]*)\)",
    re.MULTILINE,
)
_FIELD = re.compile(r"^(?P<name>IP address|Subnet mask|Router): (?P<value>\S+)$", re.MULTILINE)
_ARP = re.compile(r"\) at (?P<address>[0-9A-Fa-f]{1,2}(?::[0-9A-Fa-f]{1,2}){5}) ")
_PRIVATE_LAN = tuple(
    IPv4Network(cidr) for cidr in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
)


@dataclass(frozen=True)
class NetworkService:
    """A network service, as the service order lists it; `device` is `None` for a VPN."""

    name: str
    port: str
    device: str | None
    enabled: bool

    @property
    def physical(self) -> bool:
        """Return whether the service is a real network interface, not a tunnel or a bridge."""
        return self.device is not None and not self.device.startswith(VIRTUAL_DEVICES)

    @property
    def kind(self) -> NetworkKind:
        """Return whether the service is Wi-Fi, a cable, or neither that the port says."""
        if self.port == "Wi-Fi":
            return NetworkKind.WIFI
        if "LAN" in self.port or "Ethernet" in self.port:
            return NetworkKind.WIRED
        return NetworkKind.UNKNOWN


@dataclass(frozen=True)
class ServiceInfo:
    """A service's subnet and its router's IP address."""

    subnet: IPv4Network
    router: str


@dataclass(frozen=True)
class LanConnection:
    """A network identity and the interface and address that produced it."""

    key: NetworkKey
    interface: str
    address: str


def parse_service_order(output: str) -> list[NetworkService]:
    """Return each service `networksetup -listnetworkserviceorder` lists, in order."""
    return [
        NetworkService(
            name=match["name"],
            port=match["port"],
            device=match["device"] or None,
            enabled=match["order"] != "*",
        )
        for match in _SERVICE.finditer(output)
    ]


def parse_service_info(output: str) -> ServiceInfo | None:
    """Return the subnet and router `networksetup -getinfo` gives, if it gives a router."""
    fields = {match["name"]: match["value"] for match in _FIELD.finditer(output)}
    address, mask, router = (fields.get(name) for name in ("IP address", "Subnet mask", "Router"))
    if address is None or mask is None or router is None or router == "none":
        return None
    try:
        subnet = IPv4Network(f"{address}/{mask}", strict=False)
    except (AddressValueError, NetmaskValueError, ValueError):
        return None
    return ServiceInfo(subnet, router)


def read_lan_addresses(run: Commands) -> tuple[str, ...]:
    """Return addresses assigned to enabled physical services, not the VPN route."""
    services = parse_service_order(run(["networksetup", "-listnetworkserviceorder"]) or "")
    addresses = (
        _usable_ipv4(run(["networksetup", "-getinfo", service.name]) or "")
        for service in services
        if service.enabled and service.physical
    )
    return tuple(dict.fromkeys(address for address in addresses if address is not None))


def _usable_ipv4(output: str) -> str | None:
    value = next(
        (field["value"] for field in _FIELD.finditer(output) if field["name"] == "IP address"), ""
    )
    try:
        address = IPv4Address(value)
    except AddressValueError:
        return None
    if (
        address.is_unspecified
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
    ):
        return None
    return str(address)


def is_private_lan_address(address: str) -> bool:
    """Return whether the address is in a private IPv4 LAN range."""
    try:
        ip = IPv4Address(address)
    except AddressValueError:
        return False
    return any(ip in network for network in _PRIVATE_LAN)


def read_share_connection(run: Commands, address: str | None = None) -> LanConnection | None:
    """Read the first routed physical service, or the one with the explicit address.

    Refuse to bind when two services report the same address.
    """
    return _share_connection(run, address=address, unambiguous=False)


def read_manual_share_connection(run: Commands) -> LanConnection | None:
    """Find one physical private LAN for a CLI start without an explicit address."""
    return _share_connection(run, address=None, unambiguous=True)


type _Candidate = tuple[str, str, ServiceInfo | None]


def _share_candidates(run: Commands) -> list[_Candidate]:
    services = parse_service_order(run(["networksetup", "-listnetworkserviceorder"]) or "")
    found: list[_Candidate] = []
    for service in services:
        if not service.enabled or not service.physical or service.device is None:
            continue
        output = run(["networksetup", "-getinfo", service.name])
        if output is None:
            return []
        ip = _usable_ipv4(output)
        if ip is not None:
            found.append((service.device, ip, parse_service_info(output)))
    return found


def _share_connection(
    run: Commands, *, address: str | None, unambiguous: bool
) -> LanConnection | None:
    found = _share_candidates(run)
    routed = [row for row in found if row[2] is not None and address in {None, row[1]}]
    if unambiguous:
        routed = [row for row in routed if is_private_lan_address(row[1])]
        if len(routed) > 1:
            message = "Multiple private LAN addresses found. Use medleyplay share start ADDRESS."
            raise ConflictError(message)
    chosen = next(iter(routed), None)
    if chosen is None:
        return None
    interface, ip, info = chosen
    if info is None or not is_private_lan_address(ip) or sum(each[1] == ip for each in found) != 1:
        return None
    owners = _address_owners(run(["ifconfig", "-a", "inet"]) or "", ip)
    if owners != {interface}:
        return None
    router = _share_router(run, interface, info)
    if router is None:
        return None
    return LanConnection(NetworkKey(router, info.subnet), interface, ip)


def _address_owners(output: str, address: str) -> set[str]:
    owners: set[str] = set()
    interface = ""
    for line in output.splitlines():
        if line and not line[0].isspace():
            interface = line.partition(":")[0]
        elif interface and line.split()[:2] == ["inet", address]:
            owners.add(interface)
    return owners


def _share_router(run: Commands, interface: str, info: ServiceInfo) -> str | None:
    try:
        gateway = IPv4Address(info.router)
    except AddressValueError:
        return None
    if gateway not in info.subnet:
        return None
    lookup = ["arp", "-n", "-i", interface, str(gateway)]

    def scoped_entry() -> str | None:
        for line in (run(lookup) or "").splitlines():
            if f"({gateway})" in line and f"on {interface} " in f"{line} ":
                return parse_arp(line)
        return None

    router = scoped_entry()
    if router is None:
        run(["ping", "-b", interface, "-c", "1", "-t", "1", str(gateway)])
        router = scoped_entry()
    return router


def parse_arp(output: str) -> str | None:
    """Return the hardware address `arp -n` gives, written in full in lower case, if it has one.

    macOS drops leading zeros, so `2:f:c4:d5:e6:7` is written `02:0f:c4:d5:e6:07`.
    """
    found = _ARP.search(output)
    if found is None:
        return None
    return ":".join(part.zfill(2) for part in found["address"].lower().split(":"))


def read_network(run: Commands) -> Network | Unread | None:
    """Return the network the server is on, `None` for none, or `UNREAD` if it can't be told.

    When the ARP cache doesn't hold the router, as after a wake or a join, the
    router is pinged once, since it is on the local network, and asked again.
    """
    order = run(["networksetup", "-listnetworkserviceorder"])
    if order is None:
        return UNREAD
    for service in parse_service_order(order):
        if not (service.enabled and service.physical):
            continue
        output = run(["networksetup", "-getinfo", service.name])
        if output is None:
            # A service before this one may be the network, so which one it is can't be told.
            return UNREAD
        info = parse_service_info(output)
        if info is None:
            continue
        router = _router_address(run, info.router)
        if router is None:
            run(["ping", "-c", "1", "-t", "1", info.router])
            router = _router_address(run, info.router)
        return Network(service.kind, info.subnet, router)
    return None


def _router_address(run: Commands, router: str) -> str | None:
    arp = run(["arp", "-n", router])
    return None if arp is None else parse_arp(arp)


def run_command(args: Sequence[str]) -> str | None:
    """Run a command in the C locale and answer its output, or `None` if it failed or timed out."""
    try:
        done = subprocess.run(  # noqa: S603  # nosec B603 -- fixed arguments, no shell
            list(args),
            capture_output=True,
            text=True,
            timeout=COMMAND_TIMEOUT,
            env={**os.environ, "LC_ALL": "C"},
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return done.stdout if done.returncode == 0 else None


def probe_network() -> Network | Unread | None:
    """Return the network this Mac is on; elsewhere than macOS, the network is `UNREAD`."""
    return read_network(run_command) if sys.platform == "darwin" else UNREAD
