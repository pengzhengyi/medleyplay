# Launch profiles and live server names

> [!NOTE]
> **Status: implemented.**

## Contents

- [Goal and scope](#goal-and-scope)
- [Command behavior](#command-behavior)
- [Ownership and lifecycle](#ownership-and-lifecycle)
- [Hard switch](#hard-switch)
- [Manual LAN sharing](#manual-lan-sharing)
- [Verification](#verification)

## Goal and scope

A **launch profile** is a saved recipe; a **server name** identifies one
running process. A **Library** is still the data folder, not a server name
or profile. `--name` never resolves to a stopped folder, and `--profile`
never selects a running server. Neither changes the Library database,
account access, default exposure, or desktop launcher. One-time LAN sharing
can detect the Mac's address without saving a network preference.

## Command behavior

```text
server profile create studio --data-dir ~/Music/studio --port 8000
server profile show studio
server start --profile studio
status --name studio
server stop --name studio
```

- `server profile list`, `show`, `create`, `update`, and `remove` operate on
  saved profiles without needing a running server. Updating or removing
  a profile never changes a running server or deletes its Library. Use
  `update --forget-share-helper` to forget the saved helper.
- `server start` and `server run` accept `--profile` or an explicit
  `--data-dir`, not both, even if the folder flag is on the root command.
  An explicit `--port` overrides the profile for one run only, including
  when the override is `8000`. An explicit `--share-helper PATH` overrides
  the profile for one run only. Without a profile, existing defaults apply.
- A named profile supplies the default live name on systems with a private
  console. Use `--as rehearsal` to override it for one run, or to name a
  one-off run without a profile. No profile is saved implicitly. On systems
  without a private console, `server run --profile` still loads settings
  without assigning a name; explicit `--as` is refused.
- `--name` and `--id` select a verified live run for status, server control,
  logs, and live account operations. Pick only one of `--name`, `--id`, or
  `--data-dir`, including a root folder flag. `server list` shows live runs,
  not profiles. A log watch selected by name or ID ends with that run.
  A stopped Library's captured log is still available by data folder.
- A start command no longer accepts `--name`. A name stays fixed for the
  life of a run; remove `server rename`. Service commands select the
  registration by data folder, not a live name or profile. Service launches
  stay unnamed. With a live selector, `config list` shows live settings
  only; `startup.*` and `--scope startup` require folder selection. The
  existing `--console` gate for account operations is unchanged.

## Ownership and lifecycle

| Mechanism | Responsibility |
| --- | --- |
| Profile store | Store the canonical data folder, port, and optional Share helper path in a versioned, owner-private `profiles.json`. Use state storage on macOS and Linux, and `AppData/Local/medleyplay` inside the account profile on Windows. |
| Startup selection | Resolve profile or folder once and produce effective launch settings. Preview the effective settings with `--dry-run`; do not launch, claim a name, or write a profile. |
| Live name reservation | Normalize the short name. The server process holds one per-user OS lock for that name, from before binding listeners until cleanup. A process exit releases the lock even after a crash. |
| Private readiness and targeting | Announce the name on the owner-private console only. Resolve it alongside existing IDs, and pin the resulting command to the verified run's ID or generation. |

Foreground and detached launches share stable, owner-private lock paths
even with different environments. The server does not unlink or pass the
name lock to helpers. A name is reserved during startup and shutdown but
cannot be selected before the private console answers. Report a name
collision distinctly, including when a detached launch fails. The stop
command waits for the selected run to release its private console. That
happens after it releases the name, so it does not wait for a successor
to answer. Folder and port checks stay separate: profiles can share a Library,
but two servers cannot open it together.

Carry the verified ID or generation through confirmation, cached sessions,
and connection opening. A replacement at the same path or with the same
name must not receive credentials or writes from an already-resolved command.
For log watches, recheck the selected run after reading and before emitting
each batch from the folder's shared log. Discard a batch if a successor has
taken over.

```mermaid
flowchart LR
    P["Saved launch profile"] --> L["Resolve launch settings"]
    F["Explicit folder and flags"] --> L
    L --> R["Server reserves live name"]
    R --> S["Private console reports name and run ID"]
    S --> T["Commands target that run"]
    S --> E["Server exits and releases the name"]
    E -. "profile is unchanged" .-> P
```

## Hard switch

Do not fall back to `instances.json`, automatically migrate it, or delete it.
No command, including `service list` and `service info`, reads it.
It contains no saved ports; importing it would guess settings. Existing
Libraries are unchanged. The command guide shows how to recreate a previous
alias as a launch profile with the intended port.
An older running server without a live name is still addressable by its
verified ID, when present, or by its data folder. Do not change the desktop
host readiness line, service registrations, startup policy in
`medleyplay.toml`, or LAN sharing policy.

## Manual LAN sharing

On macOS, `--shareable` selects the saved helper or the
[recommended build location](Devices.md#macos-lan-sharing) if no helper is saved.
`--share-helper PATH` selects a different path. Saving a profile stores the
resolved path, without requiring the helper to exist yet. The `share_app`
profile field and the argument format in macOS service definitions are
unchanged. Launches that select a helper keep the main listener on loopback,
even if the helper is unavailable. The network policy still decides when to
share automatically. `share` selects a Library by folder, not a launch profile.

`share start` with no address selects an unambiguous private IPv4 address
on a physical LAN at request time. If there are multiple candidate
addresses, tell the user to specify one. A failed discovery never falls
back to a VPN route or a wildcard address. `share start ADDRESS` still
selects a specific address. Both forms use the running server's port unless
overridden. The server verifies the connection before binding and again
before publishing. A start without an address also checks that the choice
remains unambiguous. Stopping sharing cancels any in-progress detection.

This is one manual start, including on an unremembered network. It does not
remember the network, bypass **Sharing Off**, expand the startup Host allowlist,
auto-rebind on a network move, or change **Auto**. Desktop and web sharing
keep their existing behavior. An omitted address in `--dry-run` describes
detection without starting the listener.

## Verification

Detached server tests use temporary Libraries and a private test runtime
to verify discovery, collision refusal, stop, and immediate name reuse.
Other tests verify release after abrupt exit, target pinning before sign-in,
and detaching a log reader when a replacement answers.

Profile tests cover offline reads, launch overrides, selector conflicts,
and dry runs that leave the Library and registry untouched. Live and service
discovery ignore a malformed legacy registry. LAN tests use fake listeners
and connections to cover explicit addresses, port overrides, **Sharing Off**,
ambiguous detection, and cancellation before binding.
