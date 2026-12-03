# Desktop host

> [!NOTE]
> **Status: implemented for macOS; Windows and Linux are planned.** A desktop
> app for the computer that runs the server: it starts and watches the server,
> opens the player in a window of its own or in the browser, shares the server
> on the network when asked, starts at login, and tells when an update is out.
> It ships for macOS, on Apple silicon and Intel, first; Windows and Linux follow. Other devices keep playing in their
> browser, or in the player installed from it (see
> [Web client](<Web client.md#installing-the-player>)).

## Contents

- [Goal and scope](#goal-and-scope)
- [Shape](#shape)
- [Starting and watching the server](#starting-and-watching-the-server)
- [Sharing on the network](#sharing-on-the-network)
- [The tray menu and the player window](#the-tray-menu-and-the-player-window)
- [What the app carries](#what-the-app-carries)
- [Running unsigned on macOS](#running-unsigned-on-macos)
- [Updates and releases](#updates-and-releases)
- [Security](#security)
- [Testing](#testing)
- [Delivery](#delivery)
- [Later: Windows and Linux](#later-windows-and-linux)

## Goal and scope

Today the server runs from a terminal or as a macOS service, which suits a
developer. The desktop host is the same server behind an app anyone can
install: a menu-bar icon that says whether medleyplay is running and where other
devices find it, and the player one click away.

| In scope | Out of scope |
| --- | --- |
| macOS on Apple silicon and Intel, unsigned | Windows and Linux packages, for now |
| Starting, stopping, restarting, and watching the server | Signing, notarization, and installing updates by itself |
| A menu-bar menu, the player window, start at login | A player app for other devices |
| Python, the server, and an LGPL FFmpeg inside the app | Changes to the web client |
| Saying when an update is out, and where to get it | An app store |

## Shape

The app lives in `desktop/`, a package of its own beside `web/`, written in
TypeScript. Electron's main process does the work; the only page of its own is
a small offline page.

```mermaid
flowchart LR
  subgraph App["medleyplay app (Electron main)"]
    Tray[Menu-bar menu]
    Supervisor[Server supervisor]
    Updates[Update check]
  end
  Supervisor -- "spawn; stdin pipe" --> Server["python -m medleyplay server run\n--stop-on-stdin-close --announce-ready"]
  Server -- "one JSON ready line" --> Supervisor
  Tray --> Player["Player window\nhttp://127.0.0.1:port/"]
  Tray --> Browser[Default browser]
  Updates -- "release list" --> Releases[(GitHub Releases)]
```

| Part | Responsibility |
| --- | --- |
| `Supervisor` | Starts the server as a child, knows its state (*starting*, *running*, *attached*, *stopping*, *stopped*, *failed*), restarts it after a crash, stops it on quit |
| `Tray` | The menu-bar icon and menu |
| `PlayerWindow` | One window showing the server's page, or the offline page while the server is down |
| `UpdateCheck` | Finds a newer release and offers it |

Electron's `requestSingleInstanceLock` keeps one copy of the app; opening it
again brings the player window forward.

## Starting and watching the server

- **The app starts the server as its child** with
  `python -m medleyplay server run --port <port> --stop-on-stdin-close
  --announce-ready`, adding `--data-dir` only when the person chose a folder,
  and keeps the child's standard input open. When the app quits or crashes, the
  pipe closes and the server stops on its own.
- **Ready is the server's own word.** With `--announce-ready`, once it listens,
  the server prints one JSON line to standard output:
  `{"ready": true, "port": 8000, "pid": 4242, "data_dir": "…", "version": "…", "log": "…"}`.
  Only that line means ready, so a different program answering on the port is
  never taken for medleyplay. The server's log goes to its captured log file
  (`--capture-log`), which `log` names, not through pipes the app must drain.
- **The lock decides, not a check first.** The app always spawns; the data
  folder's instance lock refuses a second server, which then exits with its own
  code, *folder in use* (10). The app then finds that server with
  `server info --json` and *attaches*: it shows and opens that server, says
  which version it is and warns when it differs from the app's, and never stops
  it. Every 30 seconds it checks that server still runs, follows it if it has
  started again on another port or version, and starts its own once it has gone.
  A folder in use with no server to attach to, as when a command holds it for a
  moment, counts as a crash and is tried again.
- **The port is fixed,** 8000 unless chosen in the menu. A port taken by another
  program makes the server exit with its own code, *port busy* (11), and the menu
  and the offline page say so; the port is kept in the app's `settings.json`, and
  a menu item to choose it comes later. The app never moves to another port
  by itself: the port is part of the address other devices and installed
  players keep.
- **A crash restarts the server** after 2, 5, then 30 seconds, showing
  *starting* through the wait; a fourth crash
  within ten minutes leaves it *failed* until *Restart*. Only an unexpected exit
  is a crash: *folder in use*, *port busy*, and a refused configuration are
  told, not retried.
- **Quitting waits.** *Quit* and a restart close the server's input and wait up
  to 15 seconds for it to exit, so its Jobs end cleanly and its lock is free;
  the menu says *stopping* meanwhile. Stops and starts run one at a time, so two
  restarts never leave a server running unseen. A logout or shutdown isn't held
  up: the app quits at once, and the server, its input closed, stops cleanly on
  its own.
- **After sleep** (`powerMonitor`'s `resume`), the app reads the server's
  addresses again; timers use a monotonic clock.
- **The data folder** is the server's own default unless chosen, and the
  effective folder comes from the ready line. `npm start` during development
  passes a scratch folder, so a developer's run never touches real data.
- **FFmpeg on the path:** the child's `PATH` starts with the app's FFmpeg
  folder, where the server already looks for `ffmpeg` and `ffprobe`.

## Sharing on the network

The app's server listens on this computer only (`--host 127.0.0.1`) until
**Share on network** is switched on in the menu. Switching it on restarts the
server listening on every interface, and macOS then asks whether to let the
app's Python accept connections. The menu shows the address other devices use,
with *Copy*. Switching it off restarts the server on loopback. The choice is
kept in the app's `settings.json`, in its user-data folder.

An unsigned app's signature changes with each update, so macOS asks again after
an update. While sharing is on, the menu's *Can't Connect?* opens
[medleyplay for Mac](<../../desktop-app.md#when-devices-cant-connect>), which
walks through the network and the firewall setting.

## The tray menu and the player window

The menu holds everything the app itself does; the player window holds the web
client.

| Menu item | What it does |
| --- | --- |
| *medleyplay is running* (or *starting*, *stopped*, *attached to v…*, *failed*) | State, not clickable |
| *Open player* | Opens or brings forward the player window |
| *Open in browser* | Opens `http://127.0.0.1:<port>/` in the default browser |
| *Share on network* (switch) and the address with *Copy* | See [Sharing on the network](#sharing-on-the-network) |
| *Show data folder*, *Open log* | Finder, and Console with the log file the ready line names. Opening a file or package launches it, so the app opens only a regular `server.log` and a folder without an extension, and reveals any other data folder in Finder instead |
| *Restart server* | Restarts a server the app started |
| *Start at login* (switch) | Electron's login item; shows when macOS needs approval |
| *Check for Updates…*, or *Update to medleyplay v…* | See [Updates and releases](#updates-and-releases) |
| *Quit medleyplay* | Stops the server and quits |

- **Closing the player window leaves medleyplay running** in the menu bar; the
  app has no Dock icon while no window is open.
- **The player window** loads `http://127.0.0.1:<port>/` in a persistent session
  of its own, so it stays signed in. Media keys and Now Playing work through the
  page's Media Session, as in Chrome. While the server is down the window shows
  the bundled offline page, which says why and offers *Restart server*.
- **Open in browser** is there for people who prefer their browser; both can
  play, as two devices do.
- **Start at login** uses `app.setLoginItemSettings`. An unsigned app may need
  the person's approval in System Settings, so the menu shows the login item's
  `status` and opens that pane when it reads *requires approval*. A start at
  login is recognized with `wasOpenedAtLogin` and opens no window.

## What the app carries

Everything the server needs ships inside the app, outside its ASAR archive, as
electron-builder's `extraResources`:

| Folder | What | From |
| --- | --- | --- |
| `python/` | CPython 3.14 with medleyplay's wheel and its locked dependencies installed into it, bytecode compiled | python-build-standalone, as `uv python install` fetches it |
| `ffmpeg/` | `ffmpeg` and `ffprobe` | A minimal LGPL FFmpeg built in CI, at a pinned release checked against its SHA-256 |

- **The wheel and its dependencies** are the ones the preview installs:
  `uv build --wheel`, installed with the constraints `uv export --locked`
  writes. The console scripts uv writes are removed; the app runs
  `python -m medleyplay`.
- **FFmpeg is built for what medleyplay does:** decoding and probing the audio
  formats a Library holds, FFmpeg's own AAC encoder, and the image scaling the
  cover thumbnails use, with `--disable-gpl --disable-nonfree`. Its license and
  a note saying where its source is ship in the app. As the LGPL asks of whoever passes the
  binaries on, each release carries the exact source tarball and the script that
  built it beside the DMG, listed in `SHA256SUMS`.
- **Size,** measured in CI and recorded on each run: about 190 MB to download
  for either Mac, and 480 MB installed on Apple silicon, 495 MB on Intel, most of it
  Electron and Python. The app's Python leaves out
  what nothing runs (pip, the C headers, the shared CPython library beside an interpreter
  that has CPython built in, and Tk), and Electron keeps only the English and
  Simplified Chinese words the player speaks.

## Running unsigned on macOS

- **Ad-hoc signed throughout.** Apple silicon runs only signed code, so the
  build signs every Mach-O file in the app, `extraResources` included, with the
  ad-hoc identity (`-`), and CI checks the result with
  `codesign --verify --deep --strict`.
- **Nothing writes into the app.** Bytecode is compiled at build time and the
  server runs with `PYTHONDONTWRITEBYTECODE=1`, so the bundle's seal holds.
  Anything a dependency downloads on first use must land in the data folder or
  a cache folder, which the packaging spike checks.
- **The first launch needs the person:** macOS refuses an app from an unknown
  developer, and the person allows it under System Settings › Privacy &
  Security › *Open Anyway*. The release notes show the steps.
- **The Keychain asks again.** Secrets the server keeps in the Keychain belong
  to the program that saved them; the app's Python asks for access the first
  time, and again after an update, since its signature changes.

## Updates and releases

- **A release is a tag** `desktop-v<major>.<minor>.<patch>`. The Desktop
  workflow takes the version from the tag, for the app and for the server it
  carries, so the two say the same, and builds, packs, and checks the app as on
  every run. It then makes a DMG and a ZIP from that same app,
  with `electron-builder --prepackaged`, and a `SHA256SUMS`. A separate job, the
  only one allowed to write, attaches them to a draft release, which a person
  publishes. Every run makes the DMG and ZIP, so a release never meets a
  packaging step for the first time.
- **One app for each kind of Mac,** `arm64` and `x64`, each built, smoke-tested,
  and packed on a runner of its kind: `macos-latest`, and `macos-15-intel`, GitHub's
  last Intel image, supported until fall 2027. After that, the `x64` app is built
  on Apple silicon and checked under Rosetta. Two apps keep each download half the
  size a universal app would be, and need no merging of Python's and FFmpeg's
  binaries. The release job lists every file's checksum in one `SHA256SUMS`.
- **The app checks** GitHub's list of the repository's releases a minute after
  it starts, then every six hours, after a sleep when the last check is over an
  hour old, and when asked with *Check for Updates…*. It
  takes the newest published release tagged `desktop-v…` that is newer than
  itself. It passes over drafts, prereleases, and the repository's other
  releases. When one is out, the menu shows *Update to medleyplay v…*, which
  opens its release page: macOS installs updates only for signed apps. An
  asked-for check says when the app is up to date or the check failed; a
  scheduled one stays quiet.
- **No updater library yet.** electron-updater reads the repository's single
  *latest* release, which may one day be the server's rather than the app's. A
  check that only reports needs nothing more than the release list. Windows,
  where updates can install themselves, brings electron-updater with its own
  feed.
- **Trust rests on HTTPS and GitHub Releases.** The check sends no more than a
  generic user agent, and opens only pages of the repository's releases.
- **A server update is an app update.** The server and the app ship together.

## Security

- **The player window is the host.** The server treats loopback as the host,
  with the host's powers, so the window must never show anything but the
  server's own pages:
  - `contextIsolation` and `sandbox` on, `nodeIntegration` off, no preload;
  - `will-navigate` and `will-redirect` outside `http://127.0.0.1:<port>` are
    stopped, and `setWindowOpenHandler` sends only `http:` and `https:` links to
    the default browser;
  - `setPermissionRequestHandler` refuses every permission playback doesn't
    need.
- **Electron's fuses** turn off `RunAsNode`, `NODE_OPTIONS`, and the inspect
  arguments.
- **The offline page** is served by the main process on the app's own scheme,
  `medleyplay-app://pages/offline.html`, because a `file:` page can't read the
  app's ASAR archive once `grantFileProtocolExtraPrivileges` is off. Its Content
  Security Policy allows nothing but its own inline script and style, pinned by
  hash. Its one button is a `medleyplay:restart` link whose navigation the main
  process intercepts, so it needs no preload.
- **No secret reaches the app.** It holds no account or key.

## Testing

- **Unit tests (Vitest)** for the supervisor's states, restarts, and exit codes,
  attaching, and the update check, with a fake child process and a fake clock.
- **Server tests (pytest)** for `--announce-ready` and the *folder in use* and
  *port busy* exit codes, each on a real server started as the app starts it.
- **A smoke test in CI** on each packed app, `arm64` and `x64`: `--smoke` runs the bundled server
  on a scratch data folder and a free port, waits for its ready line, checks
  that the page answers and that the bundled `ffmpeg` and `ffprobe` run, and
  quits; CI then checks that the app's signature still holds. It also makes a
  cover and a song with the bundled FFmpeg, thumbnails the cover through the
  server's own thumbnailer, probes the song, and loads the offline page in a
  hidden window. `--smoke-hold` then runs the server and waits, so CI can kill the
  app outright and check that the server stops too.
- **By hand before each release:** a first launch from a quarantined DMG, start
  at login, *Share on network* with a phone, the player window's media keys, and
  a logout with the app running, which the app must not interrupt and after
  which the server must have stopped.

## Delivery

Each step is one pull request:

1. **Packaging spike:** the server hooks (`--announce-ready`, the two exit
   codes), `desktop/` with a minimal main process that starts the bundled
   server and opens the player window, Python and FFmpeg bundled, ad-hoc
   signing, and the CI smoke test. This is where the unknowns are.
2. **The app around the server:** the supervisor's restarts and attaching, the
   menu, single instance, start at login, *Share on network*, and the offline
   page.
3. **Updates and releases:** the update check and the release workflow.

## Later: Windows and Linux

The same app, with what each system needs:

- **Windows:** an NSIS installer whose updates electron-updater installs;
  BtbN's LGPL FFmpeg pinned to a month-end build; a firewall rule or in-app help
  when the network profile blocks devices; SmartScreen's *Run anyway* on first
  install.
- **Linux:** an AppImage, which needs `libfuse2` on recent Ubuntu and runs into
  AppArmor's limits on user namespaces; the autostart entry is rewritten from
  `APPIMAGE` on each start.
