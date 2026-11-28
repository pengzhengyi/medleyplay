# Modern platform and browser compatibility

> [!NOTE]
> **Implemented.** CI verifies the player and server on representative platforms.

## Scope

The **host** runs the Python server and owns the Library. The **client** runs the
built player in a browser. Verify both on macOS and Linux, and verify Windows
as a client. Native Windows hosting is a separate design: the server relies on
POSIX file locks, descriptor-relative operations, positioned audio reads, and
process-group cleanup.

## Verification matrix

| Environment | Client check | Server |
| --- | --- | --- |
| Linux | Full Chromium suite; Chrome Stable smoke | Real |
| macOS | WebKit smoke at desktop and phone sizes | Real |
| Windows | Chrome and Edge Stable smoke | Test API |

Each smoke test runs the production build. The Windows test uses the same
assets in a separate test directory and serves real WAV bytes over HTTP.
It exercises the LAN client, not Windows server behavior.

[Playwright WebKit](https://playwright.dev/docs/browsers#webkit) on macOS is a
proxy for Safari, not Apple's release browser or a physical iPhone. The matrix
does not cover every browser and platform combination, legacy browsers, OS
playback controls, credentials, or the macOS sharing helper.

## Acceptance

- [x] Keep the existing Linux suites and coverage floors, and require each
  smoke lane in the Frontend check. The report must show a pass for each
  required scenario, not just a successful setup or a successful job.
  Keep each lane's failure report separate.
- [x] Play a Library track from a click, observe the audio advance, seek, and
  open and close Now Playing. Check controls at a phone size using taps.
- [x] Play a ZIP-backed track through the real server on each host. On Windows,
  serve synthetic audio and a test API instead of starting the Python server.
- [x] Keep tests headless and use disposable data; no live music, logins, or
  provider requests.
- [x] Document how to check the same flow in current Safari.

## Check released Safari

Use a disposable server with a folder and a ZIP archive of test audio. Open
the player in Safari and sign in. Play a folder track, seek well ahead, and
confirm that playback continues. Open and close **Now Playing**, then play
the ZIP-backed track. On an iPhone, check that the same controls can be tapped
without zooming. Record the OS and Safari versions, app revision, and whether
the test used loopback, LAN HTTP, or HTTPS. A WebKit CI result does not replace
this check.
