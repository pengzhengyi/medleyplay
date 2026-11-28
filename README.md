# medleyplay

Play music on your local network, from your own files and from Bilibili.

> [!NOTE]
> **Status: rewrite in progress.** The 2019 prototype has been retired, and the
> new player is being designed. Nothing here is usable yet; see
> [`CHANGELOG.md`](CHANGELOG.md) for what has changed.

## Running the server

Run the server on macOS or Linux. Windows can connect to either host using
current Chrome or Edge. See the [compatibility matrix](docs/contributing/design-notes/Compatibility.md)
for what is checked in Chrome, Edge, and WebKit, and how to verify Safari.

The server keeps its data (its database, covers, downloads, and its config file,
`medleyplay.toml`) in one folder: by default `~/Music/medleyplay` on macOS, and
`$XDG_DATA_HOME/medleyplay` on Linux. Every command takes `--data-dir <folder>`
to use another, as does `MEDLEYPLAY_DATA_DIR`.

```bash
uv run medleyplay serve                    # every interface, port 8000
uv run medleyplay serve --safe-mode        # with every plugin off, for this run
uv run medleyplay reset-password <name>    # a lost password; signs the Account out
uv run medleyplay devices                  # with the server stopped: the allowed devices
uv run medleyplay devices choose allow-all # … or what happens to new ones
uv run medleyplay move-data [<folder>]     # with the server stopped: move the data folder
```

`move-data` copies the data folder to `<folder>`, by default the default one,
checks the copy (every file's size and the database's integrity), and only
then deletes the old folder. On a Mac whose data is still in
`~/Library/Application Support/medleyplay`, where it was kept before, `serve`
asks whether to move it; a server started where it can't ask, such as by a
service manager, keeps using it there and says how to move it.

The server serves the web player, which you build once, and again after
changing it; it needs Node 24+:

```bash
cd web && npm ci && npm run build          # writes the player into the package
```

Open `http://<this machine>:8000/` on any device on the network. On a new
server, the first page creates the first Account, which is the admin. Each
device plays in its own browser, with its own queue, and the lock screen's
controls work through the Media Session API. Add a host name the server should
answer to, such as a router's DNS name, with
`MEDLEYPLAY_ALLOWED_HOSTS=music.home`.

On macOS, the opt-in [LAN sharing pilot](docs/contributing/design-notes/Devices.md#macos-lan-sharing)
keeps the server private to the Mac and lets you authorize **Medleyplay Share**
separately in the firewall.

To add music from Bilibili, turn its plugin on in `medleyplay.toml`, as below.
It is off by default because yt-dlp
can't read Bilibili until an upstream fix ships. Then save your Bilibili login
from an exported cookies file with `PUT /api/me/linked-accounts/bilibili`.
Choose *Bilibili* in the search box and paste a video link or code. Choose
which parts to add now, or resume the lookup from *Downloaded* after a restart.
Only the parts you confirm start downloading. The login stays in the macOS
Keychain. See [Manual downloads](docs/contributing/design-notes/Manual%20downloads.md)
for the API and manual entry.

Until the Libraries view arrives, register a folder or a zip archive of your
music through the API at `http://<this machine>:8000/docs` with
`POST /api/libraries`, such as
`{"name": "Music", "kind": "folder", "path": "~/Music"}`; its scan shows in
`GET /api/jobs`, and its songs in the player. A song compressed in a zip archive
is copied once into the cache in the data folder, and shows *Preparing* until
then.

To keep songs on this machine, turn a Playlist's `keep_downloaded` on with
`PUT /api/playlists/{id}`; its Bilibili songs download in the background and
stay. A smart playlist's `rules`, such as *favorites added in the last 30
days*, choose its songs as they change. An admin can cap the space downloads use
with `PUT /api/settings`; the least favorite downloads no Playlist keeps then make
room, but never one played or kept in the last day. `GET /api/storage` shows the
space in use, and `GET /api/storage?limit=<bytes>` what a new cap would remove.

The config file is optional; a missing setting takes its default, and a change
applies on restart. This one lets the admin add Accounts beyond the first,
turns the `bilibili` plugin on, and turns the tag reader off:

```toml
multiple_accounts = true

[plugins.bilibili]
enabled = true

[plugins.tinytag-tags]
enabled = false
```

`[[mode.checks]]` tables, each a `url`, a `status`, and an optional `body`,
replace the connectivity checks *Auto* uses to tell whether the internet can be
reached; see the [Mode](docs/contributing/design-notes/Mode.md#auto) note.

> [!TIP]
> When the macOS firewall is on, other devices can't connect until Python is
> allowed incoming connections: accept the prompt on first start, or add it in
> System Settings › Network › Firewall › Options.

## Development

Setup, the checks CI runs, and the pull-request checklist are in
[`CONTRIBUTING.md`](CONTRIBUTING.md). Agents start at [`AGENTS.md`](AGENTS.md).

## Security

Please report vulnerabilities privately, as described in
[`SECURITY.md`](SECURITY.md).

## License

[MIT](LICENSE)
