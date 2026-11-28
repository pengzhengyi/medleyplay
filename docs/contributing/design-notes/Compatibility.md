# Modern platform and browser compatibility

> [!IMPORTANT]
> **In progress.** Verify the current player and server on representative
> platforms without changing the app's architecture.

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

Each smoke test runs the production build. [Playwright WebKit][webkit] on macOS
is a proxy for Safari, not Apple's release browser or a physical iPhone.
The matrix does not cover every browser and platform combination, legacy
browsers, OS playback controls, credentials, or the macOS sharing helper.

[webkit]: https://playwright.dev/docs/browsers#webkit

## Acceptance

- [ ] Keep the existing Linux suites and coverage floors, and require each
  smoke lane in the Frontend check. Keep each lane's failure report separate.
- [ ] Play a Library track from a click, observe the audio advance, seek, and
  open and close Now Playing. Check controls at a phone size using taps.
- [ ] Play a ZIP-backed track through the real server on each host. On Windows,
  serve synthetic audio and a test API instead of starting the Python server.
- [ ] Keep tests headless and use disposable data; no live music, logins, or
  provider requests.
- [ ] Document how to check the same flow in current Safari.
