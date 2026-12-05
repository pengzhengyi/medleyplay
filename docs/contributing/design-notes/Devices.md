# Devices

> [!NOTE]
> **Status: built.** This note describes which devices may reach the
> server: the household's choice for new devices, how a new device asks and is
> answered, and the list of allowed devices in Settings. Signing in, which
> comes after, is in [Architecture](Architecture.md).

## Contents

- [Principles](#principles)
- [Who is admitted](#who-is-admitted)
- [The host](#the-host)
- [macOS LAN sharing](#macos-lan-sharing)
- [A device](#a-device)
- [Asking and answering](#asking-and-answering)
- [Settings and the API](#settings-and-the-api)
- [From the host's terminal](#from-the-hosts-terminal)
- [The web client](#the-web-client)
- [What it protects](#what-it-protects)
- [Testing](#testing)
- [Left for later](#left-for-later)

## Principles

- **A device is admitted before anyone signs in.** A device the household
  hasn't let in can't reach the sign-in form's API, so it can't guess passwords
  or lock an account out with wrong ones.
- **The host is always admitted.** A direct request from the machine the
  server runs on is never asked about.
- **One choice, for new devices:** *Ask first*, the default, *Allow all*, or
  *Block new devices*. Allowed devices keep their access under each; Remove is
  how one loses it. An admin makes the choice.
- **An answer is remembered per device, not per address.** A phone keeps its
  answer when the router gives it another address; a browser whose data is
  cleared is a new device and asks again.
- **Only allowed devices are stored.** A device waiting for an answer, or
  turned away, is kept in memory and forgotten on restart; it simply asks
  again.
- **No change cuts off the device making it.** An admin on a phone can't
  remove that phone from that phone, and leaving *Allow all* from it allows
  it.

## Who is admitted

A pure function decides, from the choice, where the request comes from, and
what is known of the device:

| Request from | Ask first | Allow all | Block new devices |
| --- | --- | --- | --- |
| The host | admitted | admitted | admitted |
| Any device, before the first account exists | admitted | admitted | admitted |
| An allowed device | admitted | admitted | admitted |
| A new or waiting device | waits | admitted | refused |
| A device turned away | refused | admitted | refused |

- **Allow all opens the door and records nothing.** Its devices aren't added
  to the list, so changing back to *Ask first* asks each of them, a guest's
  phone included. The one device that isn't asked is the one making the
  change: it is allowed then, with its session, and given its cookie.
- **A choice other than *Ask first* answers every waiting device.** The list
  of waiting devices empties; each is admitted or refused when it next asks.
- **In standalone mode, the household may set up from a phone.** The device
  that sets up is allowed. The macOS pilot requires setup on the Mac before
  starting LAN sharing.
- **Upgrading keeps everyone in.** The upgrade marks each session it finds, and
  a browser holding one is allowed the first time it asks, so a server with no
  screen isn't locked out by the upgrade. Sessions idle out after 30 days, so
  this ends by itself. Setting up from a device other than the host marks its
  session the same way, so should allowing it fail, it is allowed when it next
  asks.

A request that isn't admitted gets `403` with code `device_waiting` or
`device_refused`. What still answers: the web client's files, so a waiting
device can say it is waiting, and `GET /api/device`, its own state. Every other
path under `/api`, sign-in included, is refused, as is the API's description
at `/openapi.json`, `/docs`, and `/redoc`.

The check is a middleware that runs after the Host check and before the Origin
check.

## The host

A request comes from the host when its peer address is a loopback address or
the address it connected to. That needs no list of the machine's addresses, so
a new interface or a new DHCP lease changes nothing.

- **Only the connection decides**, never a header: the Host check accepts
  `Host: localhost` from any peer. An IPv4 address seen through an IPv6 socket,
  as `::ffff:192.168.1.5`, is unwrapped first.
- **Forwarding headers are ignored.** The server runs with Uvicorn's
  `proxy_headers` off, so `X-Forwarded-For` never becomes the peer, and a
  request carrying a header a proxy adds, as `Forwarded`, `X-Forwarded-For`,
  `X-Real-IP`, or `Via`, is never the host: behind a proxy on the host, every
  request would otherwise come from loopback.

## macOS LAN sharing

The pilot runs one Uvicorn process. It answers the Mac's browser on loopback.
A separate, locally signed **Medleyplay Share** app owns the only LAN listener
and forwards HTTP requests over a private Unix socket. The server verifies the
bundle's signature at launch and checks the socket peer against the helper
process it started. The helper supplies the address it observes for the waiting
list and its per-address limit; that address never grants host privileges. A
browser on the Mac must use the loopback URL to be the host speaker or show a
folder in Finder.

First [build the web player](../../../README.md#running-the-server) in this
checkout. Build the helper with a supported Go toolchain and the macOS
command-line tools:

```bash
mkdir -p "$HOME/Applications"
share_app="$HOME/Applications/Medleyplay Share.app"
sh tools/macos/share/build.sh "$share_app"
```

Authorize the new **Medleyplay Share.app**, not the earlier probe or Python,
in **System Settings → Network → Firewall → Options**. Then start the server:

```bash
uv run medleyplay server run --shareable
```

`--shareable` uses the recommended build location shown above. If you built
the helper elsewhere, use `--share-helper PATH` instead.

Open `http://127.0.0.1:8000/` on the Mac and finish account setup. In
**Settings → Network → LAN sharing**, give the current network a nickname
and remember it. An admin can rename a remembered network or save a different
sharing mode from the same panel.

| Sharing mode | Behavior |
| --- | --- |
| **Sharing Off** | Stops sharing on this network and prevents new starts. |
| **Manual** | Starts only when an admin asks. Changing to Manual leaves a share already running. |
| **Auto** | Starts when enabled on the current network and when the server starts on that network. **Stop sharing** stops this session without clearing Auto. |

An unremembered network never starts automatically. The server matches a
remembered network by its subnet and the router address read on the same
physical interface, not by the Mac's current IP. It stops a running share
when it detects a connection change and does not start on the new network.
A validation or bind failure leaves the localhost player available. The
saved choice and the actual listener's URL are shown separately.

Only a signed-in admin on the direct localhost listener can use the
`/api/lan-sharing` endpoints. Edits carry the profile revision and the
connection shown when the panel read them. A stale connection or revision
requires reading the settings again. Network identity selects a sharing
policy; it does not grant device access or change [Internet Mode](Mode.md).

On macOS, the server discovers its LAN addresses from physical network
services, not the VPN's default route. If a VPN blocks local connections,
allow LAN access on the devices using it. Device approval still applies.

The owner can still start a one-time share from Terminal on an unremembered
network or a remembered network that permits it. `share start` detects one
private IPv4 address on a physical LAN, or asks for an explicit address if
more than one is eligible. The address must be allowed when the server started.
If the address is new, restart the server; for an address the Mac does not
discover at startup, see `MEDLEYPLAY_ALLOWED_HOSTS`.

```bash
uv run medleyplay share start
uv run medleyplay share status
uv run medleyplay share stop
```

For another data folder, pass `--data-dir` after `share`. The running server's
port is the default. See [the management console](../../management-console.md#share-on-the-lan-from-the-shell)
for explicit address and port overrides. The host's **Devices** window shows the
running helper's URL instead of the Mac browser's address. The URL confirms
the helper is listening; open it from a phone to verify access. `share stop`
closes shared streams and keeps local playback and device approvals.

This pilot sends HTTP without encryption. Use it on a trusted LAN only; do
not forward its port through a router. A rebuilt app may need to be allowed
again. The build refuses to replace an app that already exists.

## A device

A device is a browser holding a `medleyplay_device` cookie: a random token,
HttpOnly and SameSite Lax, kept for 400 days, the longest a browser keeps a
cookie. Only the token's SHA-256 hash is stored, as for sessions. A cookie the
server didn't give is ignored and replaced, so one planted by another site on
the same host does nothing.

| Field | What it is |
| --- | --- |
| `id` | Random, so an answer given to a device that was forgotten can't reach another |
| `name` | What the household calls it, as "Mia's phone"; none until an admin names it |
| `label` | What the browser says it is, as "Safari on iPhone" |
| `address` | The address it last connected from |
| `allowed_at`, `last_seen_at` | When it was allowed, and last connected |

- **Only `GET /api/device` gives a cookie.** The web client asks it first and
  waits for the answer, so a page's first few requests, sent at once, can't
  make a device each. A crawler or a link preview that only fetches the page
  leaves nothing.
- **A session belongs to the device it signed in on.** Removing a device ends
  its sessions, and with them its event stream within 15 seconds, so allowing
  it again later means signing in again. The host's sessions belong to no
  device. The stream also checks every 15 seconds that its device is still
  admitted, so one let in by *Allow all* stops hearing once the choice changes.
- **The label is a guess for people**, worked out from the User-Agent in a few
  lines: the browser (Edge, Chrome, Firefox, Safari) and the system (iPhone,
  iPad, Android, Mac, Windows, Linux). Nothing decides on it.
- **A name is the household's**, given by an admin once the device is
  allowed, so Allow stays one click. It is trimmed, at most 40 characters,
  with no line breaks or other control characters; a blank one clears it, and
  the label shows again.
- **`last_seen_at` is written at most once a minute** for a device, so
  admitting a request reads memory without writing to the database. The
  service keeps the choice and the allowed devices in memory, written through
  on every change; one server process owns the database. A change commits
  first and then changes memory, one change at a time, so a failed commit
  changes nothing and admitting a request never waits on a write.

## Asking and answering

```text
phone: GET /api/device ──> waiting, code 4821, cookie set
phone: "Waiting for approval. Code 4821" ── asks again every 3 s
host:  header shows "1 device waiting" ──> Allow
phone: GET /api/device says allowed ──> the sign-in form
```

- **The code lets the person at the host tell which device is asking**, when
  two ask at once, or one claims to be a phone it isn't. It is not a secret.
- **Who answers: any admin, on the host or an allowed device.** The event
  stream sends signed-in admins a `devices` event with the waiting devices
  whenever one starts waiting or is answered.
- **Allow stores the device; Turn away refuses it for a day**, so it doesn't
  ask again on every poll.
- **Waiting is bounded.** At most 10 devices wait, at most 3 from one address,
  each for at most an hour. A device that would be one too many is refused
  until a place frees, rather than pushing out one already waiting. A device
  on the LAN that changes its address and clears its cookies can fill the
  places; then new devices are refused, the host and allowed devices are not,
  and turning the waiting ones away frees them.

## Settings and the API

The choice is one document in `device_setting`, with a revision, like the
Mode's settings. Allowed devices are rows in `device`.

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/device` | anyone | This device's state and label, and its code while waiting; `host` for the host |
| `GET /api/devices` | admins | The choice, its revision, and the waiting and allowed devices |
| `PUT /api/devices/setting` | admins | Change the choice read at `revision`; a stale one answers 409 |
| `POST /api/devices/{id}/allow` | admins | Allow a waiting device |
| `POST /api/devices/{id}/turn-away` | admins | Refuse a waiting device for a day |
| `PUT /api/devices/{id}/name` | admins | Name an allowed device, or clear its name with `null`; one removed answers 404 |
| `DELETE /api/devices/{id}` | admins | Remove an allowed device, ending its sessions |
| `DELETE /api/devices` | admins | Remove every allowed device but this one |

Removing the device making the request answers 409, saying to remove it from
the host or another device.

## From the host's terminal

For a server with no screen, the page on the host is one SSH tunnel away:
`ssh -L 8000:localhost:8000 host`, then `http://localhost:8000`, reaches it
from loopback, so it is the host, admitted and able to answer devices while
the server runs. That is the first resort.

`medleyplay devices` covers the rest while the server is stopped:

```text
medleyplay devices                                    list the choice and the allowed devices
medleyplay devices choose ask-first|allow-all|block-new-devices
```

- **It runs only while no server uses the data folder.** It takes the
  server's lock first, and with a server running says to stop it or use the
  tunnel. The server keeps the choice and the allowed devices in memory, and
  waiting devices only there, so changing the database under it would be
  ignored or undone.
- **It refuses a data folder with no database**, and names the folder it
  uses, so a shell without the server's `MEDLEYPLAY_DATA_DIR` can't make and
  change an empty one.
- **A choice it makes moves the revision on**, so a Settings page that read
  the choice before conflicts when it next changes it.
- **Choosing *Allow all* says what it opens:** anyone on the network can reach
  the sign-in form until an admin chooses *Ask first*. Leaving *Allow all* from
  a phone allows that phone, so this, a restart, and one choice in Settings
  let a household locked out of every browser back in.
- **It needs no account**, as `medleyplay reset-password` doesn't: whoever can
  stop the server and write its data folder already owns it. Naming and
  removing devices stay in Settings.

## The web client

- **A waiting device shows one screen:** "Waiting for approval", its code, and
  where to answer, until the answer comes. A refused one says "This device
  can't connect." Any API call that answers `device_waiting` or
  `device_refused` brings that screen up, so a removed phone stops at once.
- **Admins see waiting devices in the header**, as a pill beside the Mode
  badge: "1 device waiting". It opens a menu with each device's label, address
  and code, and Allow and Turn away. The pill is the request's place on the
  screen, so it needs no toast.
- **Admins can manage devices in the header's Devices window or in Settings.**
  Both use the same list and policy. Match a waiting code to allow or turn
  away a device. For allowed devices, the pencil opens a name field and
  Remove signs the device out. A recorded **This device** cannot be removed
  from its own browser. **Remove all** asks first; in the window, it and
  **New devices** are under **Device policy**. Management remains available
  on the host when sharing is off; members do not see the list.
- **The list refreshes when opened, when live updates reconnect, when the
  waiting list changes, and after changes from that page.** An older read
  cannot overwrite a newer response.
  The server remains the authority for device permissions in both places.

## What it protects

The gate keeps out devices the household didn't let in: a guest on the Wi-Fi,
a neighbor on a shared network. It does not stop an attacker who can read the
LAN's plain HTTP, who could copy an allowed device's cookie as they could a
session's.

## Testing

- **Domain:** the admission table above, row by row; which peers are the host;
  the label for each browser and system.
- **Application:** a new device waits and gets a code; the waiting limits
  refuse the eleventh device and the fourth from one address, and an hour
  frees a place; a device turned away stays refused for a day; `last_seen_at`
  is written at most once a minute; a pre-upgrade session is allowed; removing
  a device ends its sessions; removing the device making the request is
  refused; a stale revision conflicts; leaving *Allow all* allows the device
  making the change; a commit that fails changes nothing; an admin names a
  device, the name outlives a restart, a blank one leaves the label, and one
  too long or holding a line break is refused; a choice made at the terminal
  makes one read before it stale.
- **Persistence:** the upgrade marks the sessions it finds, and undoing it
  keeps them.
- **Web:** through the app with test clients whose addresses are set: the host
  is admitted without a cookie; a phone waits, is allowed, and signs in; the
  client's files answer a waiting device and the API's description doesn't; a
  request from loopback carrying any forwarding header is not the host; an
  admin's event stream names the waiting devices; a phone's stream ends once
  it is no longer admitted; an admin names a phone, clears its name, and
  naming one removed answers 404.
- **Command line:** `medleyplay devices` lists the choice and the named
  device, chooses *Allow all* and says what it opens, and refuses while a
  server holds the lock or when the folder has no database.
- **Client:** the waiting screen, the header pill, and the Settings section,
  with a stand-in server. The browser tests run on the host, so they never see
  the waiting screen; it is checked with the stand-in only.

## Left for later

- Pairing from the terminal: `medleyplay devices pair` printing a one-use
  link that allows the phone opening it, so a locked-out household needn't
  pass through *Allow all*.
- Other admins' Settings pages hear of a new name only when they next read
  the devices.
