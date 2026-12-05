# Management console

Run `medleyplay` in a terminal to open an inline command prompt. Type `help`
to list commands, `help download` for a command group, or press `Tab` to complete
a command or option. `exit` or `Ctrl+D` closes the prompt. `logout` ends the
Account sessions opened in the shell.

```text
medleyplay> status
medleyplay> storage
medleyplay> service restart --dry-run
```

In scripts, use the same commands with the `medleyplay` prefix, such as
`medleyplay status --json`. A bare command with redirected input or output
prints help rather than opening the prompt. The shell takes quoted arguments,
but does not run other programs, expand variables, or interpret pipes.

- [Install](#install)
- [Check the server](#check-the-server)
- [Preview changes](#preview-changes)
- [Manage downloads](#manage-downloads)
- [Manage a macOS service](#manage-a-macos-service)
- [Manage running servers](#manage-running-servers)
- [Save launch profiles](#save-launch-profiles)
- [Share on the LAN from the shell](#share-on-the-lan-from-the-shell)
- [Inspect or change settings](#inspect-or-change-settings)
- [Migrate](#migrate)

## Install

From a checkout, use `uv run --locked medleyplay`. For a command available
from any folder, build the web player into the package and install its
wheel using [`uv tool install`](https://docs.astral.sh/uv/concepts/tools/).
Check `command -v medleyplay` first. Do not overwrite another tool's command
or replace the environment of a running managed server.

```bash
(cd web && npm ci && npm run build)
uv build --wheel --out-dir dist
uv export --locked --no-dev --no-emit-project --no-hashes \
  --output-file dist/medleyplay-constraints.txt
uv tool install --constraint dist/medleyplay-constraints.txt \
  dist/medleyplay-0.0.0-py3-none-any.whl
```

Use the wheel name printed by `uv build` if the version differs. If the bin
directory shown by `uv tool dir --bin` is not on PATH, run
`uv tool update-shell` and reopen the terminal. Completion inside
`medleyplay` needs no shell configuration.

## Check the server

```bash
medleyplay server run --console
medleyplay status --json
medleyplay doctor
medleyplay storage --username alice
```

Use `--data-dir PATH` or `MEDLEYPLAY_DATA_DIR` to select a Library. If you
don't select a folder, the command uses the configured or default one rather
than another server it discovers. To target a live server, use its `--name`
or numeric `--id` from `server list`. Pick only one selector. Names and IDs
belong to a run, not the Library: after a restart, look up the new ID.
Use the data folder for stopped Libraries and macOS service registrations.
Status and doctor do not create a database. Use `status --require-ready`
when a script must fail unless the server is ready.

Storage and Download operations require an Account. Passwords are
hidden when prompted; scripts can supply an Account password with
`--username NAME --password-stdin`. In the interactive shell, sign in once
with `server login --id 2`, then select the same server for commands such as
`storage --id 2`. `server logout --id 2` signs out of that server only.
Use `logout` or exit to end all shell sessions. A restart or expired session
requires signing in again. The console keeps no credentials or command
history on disk.

`storage` shows disk capacity as bars beside Downloads, cache, pending
reservations, and free space. It reads the server's storage summary rather than
scanning folders. Use `--json` on supported commands to keep the data in a
format scripts can read.

## Preview changes

Append `--dry-run` to a command such as `service restart`, `download confirm`,
`service install`, or `migrate data` to see the action and selected data
folder. It takes precedence over `--yes` and `--apply`. These previews do
not sign in, open the database, or change files and services. A name or ID
uses read-only discovery to find the running server.
They describe the requested action, not whether the running server would
accept it. Read-only status checks can still report readiness.

For a whole read-only shell, run `medleyplay --dry-run`. To preview a
download command as JSON, use `medleyplay download --json retry JOB_ID --dry-run`.

## Manage downloads

```console
medleyplay download lookup VIDEO_LINK
medleyplay download show LOOKUP_ID
medleyplay download confirm LOOKUP_ID --part 1 --part 3
medleyplay download watch JOB_ID
medleyplay download import TRACK_ID ./authorized-audio.m4a
```

Confirming adds the selected parts through the existing server. A blocked
download does not switch routes or tools. Stopping a watch leaves the Job
alone. Use `--yes` for confirmed changes in scripts.

## Manage a macOS service

```console
medleyplay service install --dry-run
medleyplay service install
medleyplay service list
medleyplay service start
medleyplay service stop
medleyplay service uninstall
```

Use the wheel installation, not an editable checkout, for the service.
Registration is opt-in. The service listens on loopback by default and
does not launch at login. To [prepare for LAN sharing](#share-on-the-lan-from-the-shell),
use `service install --shareable` or supply a custom helper with `--share-helper PATH`.
`service info` reports the selected registration. `service stop` stops the server without removing
its registration; `service restart` waits for shutdown and readiness.
`service uninstall` refuses a running service and leaves the Library and
its logs in place. Service control is available only on macOS.

## Manage running servers

```console
medleyplay server list
medleyplay server start --as studio --data-dir ~/Music/studio --port 8000
medleyplay server info --name studio
medleyplay server log --name studio --watch
medleyplay server stop --name studio --dry-run
```

`server list` shows verified running servers for your OS user. Stop an
unlisted server through its original launcher. `server run` uses the
foreground terminal. `server start` starts a loopback-only server that keeps
running when you exit the shell. For a registered Library, use `service start`
instead. `server stop` waits for the selected server to shut down without
changing any service registration.

If startup times out, check `server list` and `server log` before retrying.
The server may still be starting; the timeout does not stop it.

Choose a name at launch with `--as NAME`. Names are case-insensitive, start
with a letter, and use up to 32 ASCII letters, digits, or hyphens. Another
run cannot use a name while its server is starting, running, or stopping.
The name is released when the server exits.

`server log` shows the last 50 lines by default; change the count with
`--lines`. Detached servers and newly installed services capture private,
rotating logs. An uncaptured foreground server writes to its original
terminal. With `--watch`, `Ctrl+C` detaches from the log without stopping the
server. Use `--lines 0 --watch` for new lines only.

Lifecycle commands do not sign in. Use `server run --console` to opt in to
Account operations when running in the foreground. Detached and registered
starts enable them automatically. Existing launch definitions may keep
using `serve`; use `server run` for new commands.

## Save launch profiles

A launch profile stores a Library path, port, and optional macOS Share helper
for future starts. Create it once, then start with the profile name:

```bash
medleyplay server profile create studio --data-dir ~/Music/studio --port 8000
medleyplay server start --profile studio
medleyplay status --name studio
```

`server profile list` and `show` work while the server is stopped. `update`
changes future launches; `remove` forgets the profile without stopping a
server or deleting its data. On `server profile update`, use `--shareable`
to save a helper or `--forget-share-helper` to clear it.
Explicit `--port`, `--share-helper PATH`, and `--as` override the profile
for one launch. `--profile` and `--data-dir` select different launch inputs;
do not combine them.

Forgetting the helper doesn't stop a running share. For a local-only
foreground launch without a helper, pass `--host 127.0.0.1` to `server run`.

On systems with a private console, the profile name is the default live
name; `server stop --name studio` releases it without removing the profile.
On a system without a private console, `server run --profile` can use saved
settings but has no live name.

> [!IMPORTANT]
> A previous `server rename` alias does not become a launch profile. Create a
> profile with the original Library's folder and intended port. The old
> `instances.json` file is neither read nor changed.

See the [launch profiles design](<contributing/design-notes/Launch profiles.md>)
for how the profile store and live server lifetime fit together.

## Share on the LAN from the shell

On macOS, first [build and authorize the signed Share helper](contributing/design-notes/Devices.md#macos-lan-sharing).
Use `--shareable` to keep the helper saved in a profile or, if none is saved,
use `~/Applications/Medleyplay Share.app`, the recommended build location.
Use `--share-helper PATH` to select a different path explicitly. Save either
choice in a profile to reuse it. These flags prepare the server for sharing;
a network set to **Auto** may start sharing at launch.

For example, to prepare a new server for sharing on demand:

```console
medleyplay server start --data-dir ~/Music/studio --shareable
```

For a new Library, open the localhost URL printed by `server start` and
finish account setup before starting a share.

```console
medleyplay share --data-dir ~/Music/studio status
medleyplay share --data-dir ~/Music/studio start
medleyplay share --data-dir ~/Music/studio stop
```

If the server started without a helper, restart it with `--shareable` or
`--share-helper PATH`. If the selected helper is missing or invalid, check
the startup output or `server log`, fix the helper, then restart.

`share start` detects one eligible private IPv4 address on the Mac's
physical network and uses the running server's port. If more than one
address is possible, supply one explicitly with `share start ADDRESS`.
Use `--port` for a one-time override. Both forms honor **Sharing Off** and
the server's startup Host allowlist. The command does not change **Auto**
or remember the network. Omit `--data-dir` only to use the configured or
default Library; `share` doesn't select a launch profile or live server name.

## Inspect or change settings

```console
medleyplay config list --scope startup --json
medleyplay config info live.mode --name studio
medleyplay config update live.mode offline --name studio --dry-run
medleyplay config reset live.storage_limit --name studio --dry-run
```

`config list` shows supported keys. `config info KEY` also describes the
default, allowed values, and when changes take effect. You can inspect
`startup.*` values from `medleyplay.toml` while the server is stopped. Edit
that file and restart the server to change them.

`live.*` values require a running server and an Account. The console reports
unavailable values rather than guessing defaults. An Account admin can update
or reset one live setting at a time after confirming. Reset uses the running
server's default. If someone else saves first, read the setting again before
retrying. A dry run previews the edit without signing in or changing anything.

## Migrate

```console
medleyplay migrate plan
medleyplay migrate data --to /path/to/another/folder
medleyplay migrate data --to /path/to/another/folder --apply
medleyplay migrate service --python /path/to/staged/bin/python
```

The command upgrade by itself does not move your Library. For a data move,
stop the server and keep older installations stopped. The move verifies
the new copy, retains the original for rollback, and tells you how to start
the new copy. Do not run both. After the new one accepts writes, do not use
the old copy as a current backup.

A service handoff previews the same configuration using a Python
installation staged separately from the active one. Keep the old
environment intact. Use `--apply` only when ready to switch. A failed
handoff can restore the old definition and runtime if the old runtime can
still read the data.

The existing `medleyplay move-data [PATH]` command still removes the old
folder after verifying the copy. Use `migrate data` to keep that folder.
