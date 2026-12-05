# Frontend accessibility

> [!NOTE]
> **Implemented.** The Frontend check includes a real-browser accessibility
> gate. WCAG 2.2 Level AA is the evaluation target, not a conformance claim.

## What CI checks

The headless Chromium lane serves its own production client build from a
disposable server with a synthetic Library and in-memory secrets. It does
not load site providers. The gate requires every named scenario to pass,
not just setup. It covers the first-run form and sign-in failure, Library,
browsing and search, empty views, Settings, Devices, and track menus and
editing. It also checks a named album, Match lyrics, Now Playing, and an
open Up next panel with emulated touch. The checks include both color
schemes and a user-selected light accent.

Each scan waits for the intended content. Playwright runs the dev-only
`axe-core` engine directly: scanning the current document needs neither a
second runner nor a browser adapter. Axe runs its WCAG A and AA rules
through 2.2. The gate fails on violations, rule errors, a scan with no
applicable rules, or a missing or skipped scenario. Two controls check that
the gate rejects low contrast in real markup and distinguishes a rule
error from an inconclusive result. The report keeps inconclusive results
separate from passes.

Keyboard and touch tests cover interactions an automated scan cannot prove,
including skip navigation without changing the route; visible focus at 320
CSS pixels with the player present and forced colors active; leaving a modal;
and moving a song without dragging. See
[Contributing](../../../CONTRIBUTING.md#web-client-web) for local commands and
the CI report.

## Manual checks

At release, or after a material change to navigation, dialogs, or playback,
walk the primary tasks with the keyboard and these screen reader pairs:

| Environment | Screen reader and browser |
| --- | --- |
| macOS | VoiceOver with released Safari |
| Windows | NVDA with Chrome or Edge |

1. Sign in, skip past navigation, open a result, and move between views.
2. Play, seek, pause, open Up next, and move a queued song without dragging.
3. Open and close Now Playing and Match lyrics. Check that focus returns
   and that reading order and status announcements make sense when loading,
   on an error, and after saving.
4. Repeat relevant flows at high zoom and narrow widths, with reduced motion
   and forced colors where supported. Check visible focus, contrast over
   animated or cover backgrounds, and that controls do not overlap.

Record browser, OS, screen reader, app revision, tested flows, and what was
not tested. A role assertion does not verify what a screen reader says.
Playwright does not run either screen reader; these manual runs are separate.

Review contrast findings the engine cannot resolve, including native language
and grouping controls, Settings section buttons, and Now Playing text. For
Now Playing, check the song title, artist, time labels, and lyrics with light
and dark covers. Do not mark those results as verified from the automated
report alone.
