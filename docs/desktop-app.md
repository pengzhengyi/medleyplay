# medleyplay for Mac

The medleyplay app runs the server on your Mac and lives in the menu bar. Open
the player in a window of its own, or in your browser. Other devices on your
network play in their browser once you share the server.

The app runs on Macs with Apple silicon or an Intel processor, on macOS 13 or
later.

- [Install](#install)
- [The menu](#the-menu)
- [Share on your network](#share-on-your-network)
- [When devices can't connect](#when-devices-cant-connect)
- [Your music and settings](#your-music-and-settings)
- [Updates](#updates)
- [When something goes wrong](#when-something-goes-wrong)
- [Uninstall](#uninstall)
- [Open-source software inside](#open-source-software-inside)

## Install

1. Download the DMG for your Mac from the project's
   [releases](https://github.com/pengzhengyi/medleyplay/releases): `arm64` for
   Apple silicon, `x64` for Intel. **About This Mac**, in the Apple menu, says
   which: *Chip* names Apple silicon, *Processor* an Intel one.
2. Open it, and drag **medleyplay** to **Applications**.
3. Open medleyplay. macOS says it can't check the app, because Apple hasn't
   signed it yet.
4. Open **System Settings › Privacy & Security**, and click **Open Anyway**
   beside medleyplay.

If macOS says the app is damaged instead, run this in Terminal, then open it
again:

```bash
xattr -dr com.apple.quarantine /Applications/medleyplay.app
```

## The menu

Click the waveform in the menu bar.

| Item | What it does |
| --- | --- |
| *medleyplay is running* | Says what the server is doing; not clickable |
| **Open Player** | Opens the player window, or brings it forward |
| **Open in Browser** | Opens the player in your default browser |
| **Share on Network** | Lets other devices on your network play |
| **Copy** *address* | Copies the address other devices open |
| **Can't Connect?** | Opens [When devices can't connect](#when-devices-cant-connect) |
| **Show Data Folder** | Shows medleyplay's data folder in Finder |
| **Open Log** | Opens the server's log in Console |
| **Restart Server** | Stops the server, then starts it again |
| **Start at Login** | Starts medleyplay, in the menu bar, when you log in |
| **Check for Updates…** | Asks whether a newer release is out |
| **Quit medleyplay** | Stops the server and quits |

Closing the player window leaves medleyplay running in the menu bar. The player
window and your browser can both play, as two devices do.

## Share on your network

medleyplay listens only on your Mac until you switch on **Share on Network**.
Then the menu shows the address other devices open, such as
`http://192.168.1.20:8000`, with **Copy** beside it.

Devices talk to the server over plain HTTP, so anyone else on the network could
read what they send it, sign-ins included. Share only on a network you trust,
such as your home Wi-Fi, not a café's or a hotel's.

The first time, macOS asks whether to let *python3.14* accept incoming network
connections: that is medleyplay's server. Click **Allow**. macOS asks again
after each update, because the app isn't signed by Apple yet.

## When devices can't connect

Check these, in order:

1. **Share on Network is on**, and the menu says *medleyplay is running*.
2. **The other device is on the same network** as your Mac. A guest network
   often keeps its devices apart, and a VPN on either device can too.
3. **The address is the one the menu shows**, port included. Addresses can
   change after your Mac sleeps or moves to another network.
4. **The firewall lets the server in.** Open **System Settings › Network ›
   Firewall › Options**. If *python3.14* is listed as blocking incoming
   connections, set it to allow them. If it isn't listed, switch **Share on
   Network** off and on again, and click **Allow** when macOS asks.

## Your music and settings

The server keeps its data in `~/Music/medleyplay`: its database, covers,
downloads, and its config file. Your own music stays in the folders you added. The app uses the same folder as a server you
start yourself, so you can switch between them.

When a medleyplay server is already running on that folder, started from a
terminal or as a service, the app uses that server rather than starting a
second one. Its menu then says *Using medleyplay … , started elsewhere*.

The app's own settings are in
`~/Library/Application Support/medleyplay-desktop/settings.json`:

```json
{
  "port": 8000,
  "shared": false
}
```

To use another port, quit medleyplay, change `port`, and open it again. Add
`"dataDir": "/path/to/folder"` to keep the data folder elsewhere.

## Updates

medleyplay checks for a newer release when it starts and every few hours. When
one is out, the menu shows **Update to medleyplay** *version*, which opens its
release page. Download its DMG and replace the app in **Applications**; your
data and settings stay.

After an update, macOS may ask again to let *python3.14* accept connections, and
the Keychain may ask again for the logins the server keeps there.

## When something goes wrong

- *Port 8000 is used by another program*: quit that program, then choose
  **Restart Server**, or [use another port](#your-music-and-settings).
- *Another program is using the data folder*: a medleyplay command may still be
  running. Wait for it to finish, then choose **Restart Server**.
- *medleyplay stopped after crashing*: choose **Open Log** to see why, then
  **Restart Server**. The log is cleared when the Mac restarts.

## Uninstall

Quit medleyplay, then move it from **Applications** to the Trash. Its data folder,
`~/Music/medleyplay`, stays. Delete it too to remove medleyplay's database,
covers, downloads, and settings; the music in your own folders stays either way.

## Open-source software inside

The app carries open-source software, each with its license, inside
`medleyplay.app/Contents/Resources`:

- **FFmpeg,** unmodified, under the GNU LGPL 2.1 or later, in `ffmpeg`. Each
  release carries its exact source and the script that built it beside the DMG.
- **Python,** with the libraries built into it, in `python/licenses`, and the
  server's packages, each in its own folder under `python/lib`.
- **Electron and Chromium,** in `LICENSE.electron.txt` and
  `LICENSES.chromium.html`. Chromium's media code includes FFmpeg, under the
  LGPL; its source is part of
  [Electron's](https://github.com/electron/electron), at the version the
  release notes name.
