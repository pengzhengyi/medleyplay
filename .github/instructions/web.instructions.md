---
applyTo: "web/**"
---

# Web client conventions

The client is a **React + Vite + TypeScript** project in `web/`, managed with npm.
You need **Node 24+** to work on it. Full context is in
[`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Workflow

Run from `web/`:

```bash
npm ci
npm run dev      # live-reloading dev server; /api goes to a server on port 8000
npm run check    # typecheck + eslint + stylelint + prettier + vitest
npm run build    # typecheck and build into src/medleyplay/web/client
npm run e2e      # Playwright against the real server (needs: uv sync, npx playwright install chromium)
```

## Rules

- **Test the affected behavior locally.** Select one Vitest file or, for a
  browser interaction, a Playwright spec and title. CI runs `npm run check`,
  the production build and the full end-to-end suite.
- Let the tooling format and lint: follow `eslint.config.js`, `.stylelintrc.json`,
  and `.prettierrc.json` rather than hand-formatting or overriding rules inline. A
  rule suppression gets a comment saying why.
- **TypeScript is strict.** No `any`; type external data where it enters the client.
  Use function components and hooks; the `react-hooks` rules are errors.
- Write tests for behavior: **Vitest** and Testing Library for components, queried
  the way a user finds things (by role and label), and **Playwright** for flows that
  need a real browser. A test name states the behavior it checks.
- Tests are deterministic: no real timers or network. Mock the server API at the
  `fetch` boundary.
- Quality tools keep content-aware incremental data under the ignored `.cache/`.
- Keep the client free of secrets; it only ever talks to the medleyplay server.

## Design

- **Status shows where it happens.** The progress and outcome of an action on a
  song (a lookup, a save) show beside that song, such as a badge on its cover. The
  page-wide notice is for what has no place on screen. Screen readers still hear
  each action through a `role="status"` region. A confirmation such as *Saved.*
  fades after a few seconds (`useNote`'s `confirm`); a refusal or a conflict stays
  until the next note.
- **Self-evident, in few words.** Follow *Don't Make Me Think*: put a way to fill
  a field beside the field, and follow the conventions people know from other
  apps. Prefer an icon or a short tag to a sentence. Each icon-only control or tag
  keeps an accessible name and a tooltip.
- **Voice input for search.** Every free-text search or filter must remain
  editable with the keyboard and accept device dictation as ordinary input.
  Where the player supports its own voice input, use one shared control for
  all these fields. Start the microphone only on request, never fall back
  to sending audio to a remote service, and never submit a provider request
  from a voice result alone. See
  [Voice input for search](../../docs/contributing/design-notes/Web%20client.md#voice-input-for-search).
- **A control that started something waits in place.** It shows one spinner,
  Pico's or its own in its icon's place, keeps its label, and is marked
  `aria-busy`. Nothing else on it moves.
- **An action that saves is acknowledged at once.** After *Use*, *Save*, or
  *Approve*, the item shows that it is saving, takes no more input, and leaves or
  changes once the server has recorded it.
- **Errors sit by what they concern** and say how to fix it. A toast is only for an
  event with no place on screen, such as a background job that finished while its
  view was closed.
- **Suggestions show in place,** marked as suggested (*Suggested*, *Found on the
  web*), with *Use*, *Dismiss*, and *Change* on the item itself. Nothing suggested
  changes the household's data until someone uses it.
- **Dialogs:** a ✕ at the top right closes; there is no footer *Close* or *Cancel*;
  the main action is *Save*; no two buttons do the same thing.
- **Settings save as they change,** with a faint *Saved.* that fades.
- **Words:** plain, sentence case, and an action keeps one name throughout, so
  *Use* leads to *Used*. Each icon-only control keeps an accessible name, a tooltip
  for pointer users, and a visible focus ring.
- **Every view works** in light and dark, at phone width (390 pixels) and on a
  desktop, and holds still where reduced motion is preferred.

## Comments

The shared rules — true now, standing alone, plain words, the fact rather than the
argument, an example — are in
[`copilot-instructions.md`](../copilot-instructions.md#comments). In the client:

- A module opens with a one- or two-sentence `@file` comment saying what it does.
- **TSDoc** (`/** */`) documents exported functions, components, and types whose
  purpose is not obvious. The first sentence says what it is.
- A CSS rule gets a comment only for a layout reason the selector does not show,
  stated as it holds now.
- **End-to-end tests** describe the condition a test guards ("on a 360-pixel-wide
  screen the queue stays reachable"), not the bug it once was. A viewport size, a
  wait, or a retry gets a comment when its reason is not visible.
