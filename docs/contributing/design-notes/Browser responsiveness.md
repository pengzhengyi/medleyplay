# Browser responsiveness

> [!NOTE]
> **Implemented; performance retention approved.** Albums uses windowed rows,
> with **Reading mode** for complete-list reading.
> The Artists list stays complete. Both reuse unchanged cards during playback.
> The first Library startup sequence is unchanged.
> Gallery renders also reuse repeated count-and-duration labels.
> [Windowed Albums](#windowed-albums) has maintainer approval to ship with
> manual screen-reader review outstanding. Current-revision CI still gates merge.

## Contents

- [Scope](#scope)
- [Album rendering](#album-rendering)
- [Measured improvement](#measured-improvement)
- [Validation and limits](#validation-and-limits)
- [Crosscheck](#crosscheck)
- [Album contents during playback](#album-contents-during-playback)
- [Artist contents during playback](#artist-contents-during-playback)
- [Gallery first render](#gallery-first-render)
- [Shared translation for kind marks](#shared-translation-for-kind-marks)
- [Windowed Albums](#windowed-albums)
- [Further investigations](#further-investigations)
- [References](#references)

## Scope

Reduce unnecessary card construction, layout, and painting while keeping
complete catalog data, ordering, links, favorites, and playback actions.
The containment sections describe the full-list Albums renderer, available
through **Reading mode**. The [windowed renderer](#windowed-albums) owns
default Albums mounting; Artists and Search keep complete lists.
Neither approach paginates catalog data or changes its API.

[First Library load](First%20Library%20load.md) owns the startup sequence.
[Web client](Web%20client.md#search) owns search behavior.
The [No blank frames](No%20blank%20frames.md) note owns loading feedback.
Those behaviors are not changed by this component.

## Album rendering

**Reading mode** opts its full-list component into deferred rendering.
Search-result album lists do not opt in. Artists, artist-name choosers,
Playlists, Radio, and the virtualized Songs table do not use this containment.
The opt-in uses a CSS class, not translated labels.

Each album's list item supplies an inline-size container. Its link uses
`content-visibility: auto`, so the browser can skip offscreen descendants
while keeping the link available to keyboard navigation and browser
search. The link owns its hover shadow and focus outline. Applying paint
containment to its outer list item would risk clipping those effects.
The favorite badge and cover ring remain inside the link's padding.

The reserved content height follows the existing card geometry:

```text
square cover width = list-item width - twice the link padding
content height = square cover + cover margin + title line
                 + metadata line + two grid gaps
```

Container-query units supply the current width; the existing padding,
spacing, metadata font size, and line height supply the remaining
dimensions. Shared CSS variables keep those values consistent with the
rendered card. There is no fixed desktop height, JavaScript measurement
loop, or item-count threshold.

An `@supports` rule leaves the original rendering in place when the
required CSS is unavailable. Containment changes rendering work, not
which records exist or which albums Play and Shuffle consider.

## Measured improvement

The final comparison uses production baseline and candidate builds,
Chrome 158 on an Intel Core i9 Mac, a 1280 by 800 viewport, native CPU
speed, 60 ms simulated network latency, and 1,048,576 bytes per second.
Both builds use the same disposable synthetic database. No measurement
uses the household server or its credentials.

Each sample opens a fresh browser context, loads Library, allows the
initial secondary work to settle, and then clicks Albums. The measurement
runs from the click event to the first album link and subsequent animation
frames. It is a lab view-readiness measurement, not field INP or an exact
paint timestamp. The harness verifies the candidate's computed containment
style and equal album counts before accepting a sample.

Seven adjacent pairs per catalog alternate baseline and candidate order.
The table reports separate medians and the median saving within each pair;
those two ways of summarizing the data need not subtract to the same value.

| Synthetic tracks | Album cards | Baseline median | Candidate median | Paired saving | Paired reduction | Improved pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,906 | 890 | 1,081 ms | 838 ms | 205 ms | 19.8% | 7/7 |
| 7,000 | 3,267 | 4,877 ms | 3,335 ms | 1,543 ms | 31.6% | 7/7 |

Paired savings range from 81 to 1,534 ms in the smaller fixture,
and from 283 to 3,998 ms in the larger fixture.
Measured browser layout work falls by a paired median 220 ms and 1,142 ms,
respectively. Layout savings are not equal to end-to-end savings.
The shared machine still varies in load; these figures are comparative
lab results, not guarantees for every device.

The rendering experiment for Artists did not justify retaining it.
At 1,906 tracks it regressed by a paired median 43 ms; at 7,000 tracks
the paired improvement was only 13 ms and two pairs regressed. Artists
therefore keeps its existing rendering rather than gaining an arbitrary
size threshold.

**No first-Library-load improvement is claimed.** Measurements of
Artists-to-Albums navigation with both galleries changed do not isolate
Albums rendering and are not used as the final result.

## Validation and limits

The browser regressions exercise the real production build with synthetic
catalog responses. They verify that offscreen album content is skipped,
every link remains present, scrolling reaches the last album, and clicking
it opens the correct page. They also cover unchanged Artists and search
galleries, favorites, keyboard focus, and phone-width navigation.

Responsive checks resize from desktop to phone and back with normal and
enlarged text. They compare the contained layout with the same DOM using
ordinary rendering: the first card stays within 0.05 CSS pixels, the last
within 0.1, and the complete test grid within 4. These tolerances account
for accumulated fractional layout rounding, not missing cards.

Separate captures compare a favorite album with a cover image in light
and dark themes, hovered and keyboard-focused. The phone-width captures
are pixel-identical. Desktop captures have minor heart antialiasing and
roughly one pixel of lower focus-edge rounding; strict zero-difference
comparisons are not identical. Independent visual review finds the focus
outline intact and no material clipping or layout change.

The checks use installed Chrome rather than a newly downloaded browser.
They are not measurements from physical phones or other browser engines.

## Crosscheck

- [x] Keep the complete list in full-list mode and whole-catalog playback actions.
- [x] Skip offscreen album rendering without changing first-card layout.
- [x] Preserve keyboard focus, hover feedback, favorites, and navigation.
- [x] Exercise resizing and enlarged text without a fixed card-height guess.
- [x] Leave Artists, search galleries, Playlists, Radio, and Songs unchanged.
- [x] Compare the retained production implementation at both catalog sizes.
- [x] Obtain independent implementation and visual reviews.

**Achieved:** Albums renders less offscreen content and opens faster in the
paired comparisons, with its controls and list intact.

**Changed:** Only Albums uses containment. The candidate for Artists does not
meet the requirement to retain demonstrated latency gains.

**Outside offscreen rendering:** First-Library startup and playback-update
rendering are separate concerns.

## Album contents during playback

> [!NOTE]
> **Implemented.** Reuse unchanged album cards while keeping
> playback controls and changing Library data current.

### Playback measurements

Foreground Chrome compares baseline and candidate production builds on a
loopback server. Each fresh browser context plays local silent WAV audio
with two Up next entries. Only the local-file plugin is enabled; neither
household data nor outside sites are used. Both builds keep all album cards
and the existing offscreen containment.

There are seven adjacent pairs per fixture, alternating which build runs
first, at 1280 by 800 with no artificial CPU slowdown. Three-second windows
are normalized by their recorded elapsed time, which ranges from 3.002 to
3.020 seconds. Each sample then presses Enter on **Volume down** three times
and verifies both the audio volume and its displayed value. Event Timing
measures each `keydown` through its next paint; the sample contributes the
median of those three interactions.

| Album cards (tracks) | Measure | Baseline median | Candidate median | Median paired saving |
| --- | --- | ---: | ---: | ---: |
| 890 (1,906) | Scripting per elapsed second | 678 ms | 43 ms | 635 ms (93.8%) |
| 890 (1,906) | Keydown to next paint | 336 ms | 168 ms | 176 ms (51.2%) |
| 98 (210) | Scripting per elapsed second | 170 ms | 62 ms | 103 ms (62.6%) |
| 98 (210) | Keydown to next paint | 128 ms | 96 ms | 32 ms (25.0%) |

Columns are medians across samples; paired savings and percentages are
medians of differences within each pair. Scripting improves in every pair.
The large gallery's interaction measure improves in every pair; the small
gallery improves in five pairs and ties in two. Playback keeps advancing,
with 11–12 progress events per window and every expected card still present.
Profiles shift from repeated `AlbumList`, `KindMark`, and playable-order
work to small header and navigation work.

Both fixtures are album-dense. A Library with fewer album cards for the same
number of tracks may see a different saving. This is a busy, shared Mac:
its one-minute load average ranges from 7.2 to 30.9 during large-gallery pairs and 15.6 to
85.1 during small-gallery pairs. These are comparative lab results, not
quiet-machine estimates or field INP.

Not every metric improves. Layout costs a paired median 3.3 ms more per
elapsed second for the large gallery and 2.2 ms more for the small one.
Paused Library-to-Albums navigation, measured by a DOM and following-frame
proxy, has mixed results: paired medians are 3 ms later and 16 ms sooner,
respectively. That proxy is not a paint timestamp. Three paired Library
and Artists controls per fixture also vary; no gain is attributed to this
change in those views.

The worst of the three small-gallery key responses is slower in three
pairs, by up to 128 ms. The samples therefore do not establish improved
tail latency or prove the absence of regressions. **No startup or initial
gallery-mount improvement is claimed.**

### Rendering boundary

The Albums shell lives in `Views.tsx`; `AlbumList.tsx` owns its complete
card list. Windowed mounting is described [below](#windowed-albums).

| Part | Implementation | What stays live |
| --- | --- | --- |
| `AlbumList` | The shared card list uses React `memo` with its default comparison. | Changed albums, favorites, language, and lyrics context. |
| `Albums` | The filtered, sorted `playable` array uses `useMemo` on `tracks`. | The existing Play/Shuffle callbacks and their current playable order. |

The list already receives only album data, favorites, and the offscreen
rendering flag. Its inputs come from existing cached derivations.
There are no action callbacks to stabilize or ignore in a comparison.
The Albums shell continues rendering its current controls.

```mermaid
flowchart LR
  P["Playback progress"] --> S["Albums shell and current controls"]
  T["Tracks"] --> O["Cached playable order"]
  O --> S
  A["Albums and favorites"] --> C["Reused album cards"]
  L["Language and lyrics context"] --> C
```

Language is read inside the list, and lyrics inside its marks. Their
subscriptions continue updating through `memo`. Metadata and favorite
updates replace their input data rather than mutating it. Changes to the
current or next track may still rebuild the derived album list; removing
that occasional work is outside this component.

The complete-list renderer keeps every card and its CSS containment.
It owns neither a persistent translated-string cache nor player state.
Artist-card reuse is described
[separately](#artist-contents-during-playback).

### Playback validation

- [x] Preserve mounted-card updates for favorites, titles, artist names,
      covers, language, and complete/incomplete album lyrics.
- [x] Check lyrics-context updates with unchanged album-list props.
- [x] Preserve artist filtering and changing or clearing search queries;
      search also uses the shared album list.
- [x] Keep Play and Shuffle bound to current actions and playable tracks,
      including availability changes and an empty playable set.
- [x] Preserve complete card counts, links, keyboard focus, and responsive
      layout in light/dark and desktop/phone views.
- [x] Compare baseline and candidate in seven alternating pairs for large
      and small galleries, recording actual card counts and host load.
- [x] Measure scripting and foreground input-to-next-paint during real silent
      playback. Treat DOM/frame readiness as a proxy, not a paint timestamp.
- [x] Check navigation and the unchanged Library/Artists views for regressions.
- [x] Verify the candidate profile removes repeated card work, rather than
      hiding cards or reducing playback updates.
- [x] Obtain independent implementation review and retain only demonstrated
      benefit; do not add timing thresholds to required unit tests.

The existing component and browser suites check behavior, not private
render-call counts. Favorites-only changes update retained cards, and
lyrics context updates pass through unchanged view props without exporting
the private list for tests. Desktop and phone hover/focus captures in both
themes show no pixels differing by more than 10 channel levels. This adds
no dependency or required CI category.

## Artist contents during playback

> [!NOTE]
> **Implemented.** Reuse unchanged artist cards during playback without
> changing their contents, appearance, navigation, or update behavior.

### Artist playback measurements

Headless Chrome compares separate production builds on a loopback server
with synthetic catalogs, real silent WAV playback, and two Up next entries.
Only the local-file plugin is enabled. No household data or outside sites
are used. Seven adjacent pairs per catalog alternate the build order and
the paused/playing order, at 1280 by 800 without artificial CPU slowdown.

Three-second observation windows are normalized by their actual elapsed
time, 3.001–3.043 seconds. Every playing sample advances by about three
seconds and reports 11–12 progress events. All artist-link counts, text,
and destinations match between builds.

| Artist cards (tracks) | Measure during playback | Baseline median | Candidate median | Median paired saving |
| --- | --- | ---: | ---: | ---: |
| 382 (1,906) | Scripting per elapsed second | 111 ms | 29 ms | 83 ms (74.4%) |
| 382 (1,906) | Renderer task work per elapsed second | 127 ms | 46 ms | 81 ms (63.9%) |
| 382 (1,906) | Keydown to next paint | 40 ms | 16 ms | 24 ms (50.0%) |
| 42 (210) | Scripting per elapsed second | 59 ms | 45 ms | 14 ms (24.1%) |
| 42 (210) | Renderer task work per elapsed second | 81 ms | 65 ms | 11 ms (12.5%) |
| 42 (210) | Keydown to next paint | 40 ms | 24 ms | 8 ms (20.0%) |

Columns are medians across samples; savings are medians of within-pair
differences and percentages. Each interaction sample contributes the
median of three Enter presses on **Volume down**, with both the audio
volume and displayed value checked. All playing key events are observed
through Event Timing. Missing paused events remain unobserved, not zero
or assumed faster than the observer's 16 ms threshold.

Scripting improves in every pair: 41–79% for the large catalog and 9–39%
for the small one. The large catalog's renderer task work also improves
in every pair. In the small catalog, one pair instead costs 7.6 ms more
per elapsed second and its median key response is 16 ms slower.
Large-catalog layout costs a paired median 0.052 ms more per elapsed
second; small-catalog layout is nearly unchanged. Paused background
scripting is zero in both builds; no idle CPU saving is claimed.

The large baseline's separate CPU profile attributes 414 ms to
`ArtistList`, including 294 ms in duration formatting. The candidate has
no `ArtistList` samples; its remaining formatting sample is 1.375 ms in
`QueuePanel`. Repeated artist-card work disappears without hiding cards
or reducing playback updates.

One-minute host load ranges from 4.1 to 10.3 for the large catalog and
9.0 to 35.9 for the small one. These paired results on a shared Mac
support retaining the scripting reduction, not a universal latency or
tail-latency guarantee. **No startup or initial gallery-mount improvement
is claimed.**

### Artist rendering boundary

The shared `ArtistList` uses React `memo` with its default comparison,
as the album list does. The Artists view already derives its artist
array with `useMemo`; no new cache or callback adapter is needed.

| Input | Why a card may change |
| --- | --- |
| `artists` | Names, identities, counts, durations, ordering, or search results change. |
| `favorites` | An artist is favorited or unfavorited. |
| `links` | Artist bindings, chosen names, or photos change. |
| `label` | An artist-name chooser or another caller changes its list label. |
| Language subscription | Translated labels and counts change even when props do not. |

All props participate in the comparison. The existing immutable data
updates provide new references. `useWords` remains inside the list, so
language changes still reach retained cards without retaining translations
between renders.
The list has no playback commands or position input.
Current or next Track changes may rebuild the derived artist array; reuse
is expected between progress updates, not across every Track transition.

```mermaid
flowchart LR
  P["Playback progress"] --> S["Current view and player"]
  A["Artist data, favorites, links, label"] --> C["ArtistList"]
  L["Language subscription"] --> C
  C --> G["Complete artist cards and links"]
```

The shared list also serves artist-name choosers and search results.
Those callers may create new arrays and render normally; this component
does not promise to optimize them. All cards remain in the DOM.
No CSS, containment, virtualization, player state, public API, dependency,
or startup behavior changes.

### Artist acceptance

- [x] Reuse artist cards for unchanged inputs during ordinary playback.
- [x] Preserve mounted updates for metadata, counts, durations, favorites,
      bindings, chosen names, and photos.
- [x] Preserve language updates with unchanged list props and keep musical
      names and navigation targets untranslated.
- [x] Preserve search and artist-name chooser contents and links.
- [x] Keep desktop and phone layout, light/dark appearance, keyboard focus,
      and every artist link intact.
- [x] Compare separate production builds in seven alternating pairs for a
      representative and a smaller catalog, with real silent audio, current
      controls, and recorded progress-event counts.
- [x] Use CPU profiles to confirm repeated artist-card work disappears;
      report scripting and renderer work separately from input timing.
- [x] Obtain independent design and implementation review. Retain only a
      demonstrated improvement; claim no startup or universal latency gain.

View tests cover artist identity, navigation, search, and mounted updates
for the inputs this boundary could retain incorrectly. Before/after
production measurements establish the performance change; CI tests use
neither timing thresholds nor private render counts.

Headless desktop/phone checks in both themes retain every card, matching
list and card geometry, visible keyboard focus, and Enter navigation to
the final artist. Five of eight hover/focus image pairs are pixel-identical;
the other three differ at eight pixels around the favorite icon, with a
maximum channel difference of 36 out of 255. No CSS changes.
The broader Library row boundary and remaining renderer work in Albums are
separate candidates, not part of this change.

## Gallery first render

> [!NOTE]
> **Implemented.** Reuse repeated count-and-duration labels within one
> render of the mounted cards.

The full-list Albums and Artists renderers construct every card before
showing the first one. Reusing lists avoids repeated work during playback,
but does not avoid this first-mount cost. CSS containment skips browser
rendering, not React element construction or text formatting.
Windowed Albums limits construction as described [below](#windowed-albums).

This change targets repeated formatting, not all card construction.
Individual pages,
API request scheduling, startup, CSS, card geometry, and route transitions
remain unchanged. Early navigation and direct gallery loads are separate
controls; a settled-navigation result does not establish startup gains.

### Render-local labels

`lengthFormatter(t?: Words)` in `format.ts` creates a formatter for one render,
sharing rounding and text construction with `formatLength` on the first
occurrence of a song count and rounded minute value. Later occurrences
reuse the resulting string.
For example, two three-song albums lasting 181 and 184 seconds both say
`3 songs, 3 min`; an album lasting 210 seconds needs a different label.
Its returned function accepts a count and duration in milliseconds.
Omitting the translator preserves the existing English fallback.

`AlbumList` and `ArtistList` each create their formatter after `useWords`,
inside the component render. The map is discarded after that render.
It is not a module cache, a hook, or a cache keyed only by language.
Memory is bounded by the distinct labels in the current list. Changed
translations, data, or favorites cause the usual render with fresh labels.
Search galleries and artist-name choosers use the same list components.

| Boundary | Required behavior |
| --- | --- |
| Song count and rounded minutes | Both participate in reuse; different counts never share a label. |
| Duration rounding to zero minutes | Preserve count-only text, including unknown durations supplied as `0`. |
| Minute rounding and hour boundaries | Preserve `formatLength` output exactly. |
| Language or metadata changes | Rebuild labels; never retain translated strings across renders. |
| Empty or one-card lists | Keep existing empty-state and rendering behavior. |
| Links, names, favorites, photos, lyrics, and playback | Keep the existing elements and update paths. |

A render-local `Map` needs no dependency or persistent invalidation
mechanism. Virtualization and progressive insertion would save more
construction work, but would change initial browser search, keyboard
access, or complete-list availability. Those are not part of this change.
Artists containment is not justified by the earlier rendering comparison.

### First-render measurements

The comparison uses separate production builds on a four-core,
GitHub-hosted Linux runner with Playwright's Chromium headless shell.
Both builds use the same dependencies and Python backend; source maps
confirm that only `format.ts` and `Views.tsx` differ among application
modules. No build runs during measurement, and no household data is used.

Each browser invocation has an unrecorded warmup. Seven adjacent pairs
alternate build order at 1280 by 844, without CPU or network throttling.
The primary catalog has 1,906 tracks with varied durations. Each sample
starts from a settled Library and verifies matching complete card text,
image references, and destinations. Times measure DOM insertion and a
subsequent frame opportunity, not exact pixel presentation or field INP.

| Gallery | Measure | Baseline median | Candidate median | Median paired saving |
| --- | --- | ---: | ---: | ---: |
| Albums | Click to content | 129.4 ms | 110.3 ms | 18.7 ms (14.5%) |
| Albums | Click to frame opportunity | 197.2 ms | 178.4 ms | 18.8 ms (9.5%) |
| Albums | Scripting | 117.7 ms | 98.5 ms | 19.2 ms (16.3%) |
| Artists | Click to content | 51.0 ms | 40.1 ms | 10.9 ms (21.5%) |
| Artists | Click to frame opportunity | 83.5 ms | 72.1 ms | 11.5 ms (13.8%) |
| Artists | Scripting | 38.4 ms | 26.9 ms | 11.4 ms (30.0%) |

Content and scripting improve in six of seven pairs for Albums and
all seven for Artists. Columns are separate medians; paired savings and
percentages need not equal differences between columns. A separate CPU
profile attributes about 30 versus 2 ms to album length formatting and
6 versus 2 ms to artist length formatting. Those sampled values are
diagnostic, not another latency comparison.

### Controls and limits

Repeated labels determine the saving. The primary catalog has 885 album
cards with 54 distinct labels and 381 artist cards with 44 labels.
A 210-track control has 93 album cards with 50 labels and 41 artist
cards with 26 labels: paired content changes are 1.4 ms faster and
0.8 ms slower, respectively.

A full-album control groups 1,906 tracks into albums of 7–18 songs.
Its 164 album cards have 136 labels; 56 artist cards have 51 labels.
Albums is a paired median 4.5 ms slower in the first comparison and
1.4 ms slower in a separate seven-pair follow-up. Artist timings are nearly
unchanged. The map has a small cost when few labels repeat; no benefit
is claimed for every catalog.

Three early-navigation pairs improve both galleries. Direct Albums
loading has a mixed first comparison, including a paired 53 ms slower
frame opportunity. A separate seven-pair follow-up does not repeat that
regression: content improves in every pair and the frame opportunity
in six pairs. All samples remain in the evidence. Direct loading is a
control, not a general startup-performance claim.

The runner waits for load at most half its core count before each
cohort and refuses samples above its core count. Observed one-minute
load is 0.86–3.06, with zero recorded CPU steal time. Every paired
baseline median is within 8% of its own three-sample reference.
Unstable shared-Mac cohorts are excluded as whole cohorts, not by
discarding unfavorable pairs. Linux font and rendering costs do not
establish macOS or physical-phone timings.

The retention bar requires at least six of seven primary content and
scripting improvements, at least 5% paired content savings, and better
frame medians. Controls must not show a repeatable regression exceeding
both 10% and 5 ms; direct startup uses a 20 ms absolute floor.

### First-render acceptance

- [x] Specify distinct counts, rounding boundaries, unknown duration, and
      render-local translation lifetime in focused tests.
- [x] Preserve all gallery text and links, including mounted language and
      metadata updates, search, and artist-name choosers.
- [x] Compare real baseline and implementation production builds in seven
      alternating pairs with varied durations, at both catalog sizes;
      check full-album grouping and capture a post-change CPU profile.
- [x] Report click-to-content and subsequent-frame measurements separately;
      these are neither exact pixel-presentation timestamps nor field INP.
- [x] Establish stable direct gallery loads and early-navigation controls.
- [x] Keep phone/desktop, light/dark, reduced-motion, last-card navigation,
      browser search, and keyboard focus unchanged.
- [x] Obtain independent design and implementation critique. Retain only
      demonstrated useful savings without a repeatable readiness regression.

CI tests assert formatting and update behavior, not wall-clock thresholds.
Performance claims require complete-card counts and matching contents in
the compared builds. Synthetic repetition alone is insufficient evidence;
varied-duration catalogs exercise both repeated and distinct labels.

## Shared translation for kind marks

> [!NOTE]
> **Implemented.** A kind mark uses its existing language subscription for
> both its kind and lyrics labels.

`KindMark` uses the same interface language for its kind and lyrics labels.
The helper signature is `useLyricsLabel(subject, t: Words)`.
`KindMark`, `PlayingKind`, and its `AlbumMark` pass their existing
translator. The helper retains its lyrics-availability context read.
The translator is required; a conditional fallback hook is not allowed.

This changes neither labels nor markup. The same parent subscription
updates both labels when the language changes, and context-only lyrics
updates remain current. Card order, browser search, keyboard behavior,
styles, and dependencies stay unchanged.

### Production comparison

Separate production builds differ only in `lyricsAvailability.ts`,
`KindMark.tsx`, and `PlayingKind.tsx`. Seven alternating pairs use a
7,000-track synthetic catalog with 3,262 album cards, a settled Library,
an unrecorded warmup, and identical complete-card contents.
Chrome runs silently at desktop width without CPU or network throttling.

| Albums measure | Baseline median | Implementation median | Median paired saving |
| --- | ---: | ---: | ---: |
| Click to content | 301.2 ms | 272.7 ms | 21.9 ms (7.2%) |
| Scripting | 292.5 ms | 262.3 ms | 23.6 ms (8.1%) |
| Click to frame opportunity | 577.8 ms | 552.1 ms | 20.9 ms (3.7%) |

Every content, scripting, and frame pair improves. Columns are separate
medians; their differences need not equal the median paired savings.
DOM insertion and a subsequent frame opportunity are lab measures, not
exact pixel presentation or field INP.

The separate CPU profile shows `useWords` decreasing from about 35 to
25 ms and `useLyricsLabel` from 19 to 8 ms. These inclusive frames overlap
and cannot be added; sampling does not account for every saved millisecond.
Browser style and layout work remain essentially unchanged.

### Controls and limits

Artists is a neutral control: it has no kind marks in its cards. Its
paired content change is 1.6 ms slower and frame change 3.2 ms slower,
below the control threshold. No improvement is claimed for Artists here.

Three-pair controls cover 1,906 tracks, a small 210-track catalog, and
1,906 tracks grouped into full albums. Albums has median paired content
savings of 6.8, 2.4, and 2.5 ms, respectively, with small or mixed frame
changes. A direct Albums load has a paired 12.3 ms content saving, but
that short control does not establish a general startup gain.

Each cohort starts below half the Mac's eight physical cores in
one-minute load and refuses samples above eight. The primary cohort's
observed load is 3.90–4.59. No build or test runs beside measurements.
Build-only diagnostics and the incomplete diagnostic with a stricter
load ceiling are not used as production retention evidence.

### Acceptance

- [x] Keep all call sites unconditional and typed, without an extra language hook.
- [x] Verify mounted language changes update kind and lyrics labels together,
      including the playing song and album marks.
- [x] Preserve context-only lyrics changes and existing glyphs, navigation,
      focus, and playback actions.
- [x] Compare real production builds in seven alternating large-catalog pairs,
      with an unrecorded warmup and matching complete-card contents.
- [x] Require at least six of seven Albums content and scripting improvements,
      paired content savings of at least 5% and 10 ms, scripting savings of at
      least 5%, and a better frame-opportunity median.
- [x] Check smaller, full-album, Artists, and direct-load controls for repeatable
      regressions; capture a separate CPU profile to confirm the cause.

Use a quiet start below half the physical core count and refuse samples
above the core count. Control regressions exceeding both 10% and 5 ms
need investigation; direct loads use a 20 ms absolute floor.
If the primary requirement is missed, drop the change rather than
expanding it into a shared-label provider or changing gallery access.

### Gallery-owned translation

> [!NOTE]
> **Implemented.** Album cards also share the gallery's existing translator,
> without changing the default kind-mark interface.

`KindMarkWithWords` takes a required `t: Words` and retains the current
rendering and lyrics-context read. `KindMark` is a small wrapper that
obtains `useWords` and delegates to that renderer.
`AlbumList` and `WindowedAlbums` subscribe for their metadata labels; their
shared `AlbumLink` passes that translator to `KindMarkWithWords`.
Other callers keep using `KindMark`.
An internal props type keeps the two component signatures consistent.

Language changes still reach album marks through the gallery, while
lyrics-only context changes update each mark without rebuilding its
parent list. All card markup, labels, glyphs, styles, links, keyboard
behavior, and browser search stay unchanged. No new provider, label
cache, viewport policy, or dependency is introduced.

The production comparison uses the same seven-pair large-catalog bar,
with source provenance limited to `KindMark.tsx` and `Views.tsx`.
The default wrapper remains covered outside the gallery; focused tests
verify supplied-language changes and lyrics-only context refresh on
the same DOM node.

On a four-core GitHub-hosted Linux runner, seven alternating pairs use
7,000 synthetic tracks with varied durations and 3,262 album cards.
Each browser invocation has an unrecorded warmup. Both production
builds use the same dependencies and backend, and complete card counts
and contents match.

| Albums measure | Baseline median | Implementation median | Median paired saving |
| --- | ---: | ---: | ---: |
| Click to content | 172.5 ms | 142.4 ms | 21.2 ms (12.4%) |
| Scripting | 160.2 ms | 130.0 ms | 20.7 ms (13.2%) |
| Click to frame opportunity | 304.2 ms | 276.6 ms | 18.3 ms (6.3%) |

Every primary pair improves. The captured kind-mark CPU frame falls
from about 33 to 17 ms; the gallery renderer no longer calls `useWords`
per card. These sampled, inclusive values are not added to the timing
savings, and a frame opportunity is not an exact paint timestamp.

Three-pair controls cover 1,906 tracks, 210 tracks, full-album grouping,
and direct loading. Albums has paired content savings of 10.4, 1.1,
1.6, and 25.6 ms, respectively. The small-catalog frame control is
0.3 ms slower. Artist controls are small and mixed; no improvement is
claimed for them. No control shows a repeatable threshold regression.

Each hosted cohort starts at load no greater than half the core count
and rejects samples above the core count. Observed load is 0.81–2.28;
CPU steal is below 0.003%, and baseline medians stay within 11% of their
own reference samples. The hosted matrix is used because later local
control attempts could not start under their quiet-load gate.

A separate Mac production comparison also improves in all seven
primary pairs, with a paired 34.9 ms content saving. Its absolute
timings are not compared with Linux timings. Neither the build-only
prototype nor the blocked local control starts substitute for the
complete hosted matrix. No startup or INP improvement is claimed.

## Windowed Albums

> [!NOTE]
> **Implemented; performance retention approved.** Render the visible album rows and a nearby
> buffer instead of constructing every card before the first useful frame.
> In-app Search remains authoritative for the whole catalog. Browser Find
> searches only mounted cards. Independent correctness and retention reviews
> are approved. The maintainer accepts the remaining manual screen-reader review
> risk; no actual screen-reader interaction review is claimed.

### Goal and boundary

Reduce Albums opening time and mounted-card count as the catalog grows,
without replacing continuous page scrolling. The complete filtered album
array stays in memory. Search, counts, order, Play, and Shuffle use their
existing data and actions, never the mounted subset.

Only the `albums` route, including its artist filter, opts in. Search
results, Artists, artist-name choosers, individual album pages, Playlists,
Radio, and the Songs table keep their renderers. No server pagination,
router replacement, new package, or first-Library startup change is included.

The implementation uses the existing `@tanstack/react-virtual` dependency.
Its window scrolling adapter already serves `TrackTable`; its measurement and
range APIs cover the required mechanism. The gallery behavior is exercised in the real browser. API fit and
correctness checks do not by themselves establish a performance improvement.

### Rendering and geometry

A **row** is a consecutive group of albums that fits the current column
count. A **window** is the visible rows, the nearby buffer, and the rows
retained for keyboard access. An **anchor** identifies the first unobscured
album, its fallback index, and its offset below the sticky header.

```mermaid
flowchart LR
  D["Complete filtered album array"] --> R["Responsive rows"]
  W["Gallery width and CSS dimensions"] --> R
  R --> V["Window virtualizer"]
  P["Page viewport and gallery offset"] --> V
  F["First, last, focused, and requested rows"] --> V
  V --> C["Mounted rows and album links"]
  C --> M["Measured row heights"]
  M --> V
  D --> A["Counts and existing playback actions"]
```

Virtualize vertically by complete rows, not by independent columns or
masonry lanes. Each rendered row uses CSS Grid in the existing left-to-right
order. The page remains the scroll container; there is no nested scrollbar.
A sized list container reserves the estimated total height, and rendered
rows occupy their corresponding vertical positions within it. Every row
has exactly the computed number of equal-width columns, including a partial final row.
The `gap` supplied to the adapter equals the CSS row gap.

CSS remains the owner of minimum card width, gaps, padding, and line
heights. Expose the existing desktop and phone minimum widths as CSS
variables rather than copying breakpoints into TypeScript. Observe the
gallery's content width, including changes caused by the navigation rail.
Derive columns from that width, the resolved minimum width, and the gap,
with at least one column. Rendering and estimation use the same values.
Resolve `rem` lengths through a small CSS sizing probe with a computed
pixel width; do not parse `10rem` as ten pixels. Observe that probe as well
as the gallery, since root text-size changes can alter columns without
changing the gallery's pixel width. Font loading also invalidates geometry.

Maintain `scrollMargin` from the gallery's document offset, including
header notices, wrapped controls, and filter changes. Read the sticky
header and bottom player/navigation bounds for `scrollPaddingStart` and
`scrollPaddingEnd`; a focused album must not be hidden by those controls.
Apply the same margins to keyboard-focused links so native Tab moves also
clear the fixed bars, leaving space for the focus outline.
Anchor offsets are relative to that unobstructed viewport. Recalculate
these bounds on relevant layout changes, not on every card's render.

Start with a geometry estimate from the square cover and the existing
single-line title and metadata. Measure only rendered rows through the
virtualization component's `measureElement`; font or text-size changes invalidate affected
measurements. Width or column-count changes invalidate row geometry and
restore the anchor. Do not mount hidden cards to measure them, collapse the
container while recalculating, or apply `content-visibility` to measured rows.
The full-list renderer keeps its existing containment.

Use two buffer rows above and below the viewport. The retention comparison
keeps this value fixed; it is not a universal low-end-device performance claim.
Always retain the first and last rows for native keyboard entry. The mounted
set is the union of visible and buffer rows, both boundary rows, one focused
row, and one pending navigation row, without duplicates. This constant
extra work preserves entry and exit without hidden focus guards. Only the
explicit full-list mode mounts every row regardless of the viewport.

| Part | Responsibility and boundary |
| --- | --- |
| `Albums` | Own complete data and existing playback controls; key the gallery by Account. |
| `AlbumGallery` | Select the renderer, observe geometry, and keep the route's mode and anchor current. |
| `AlbumLink` | Keep the cover, favorite badge, kind mark, translated labels, and destination identical in both modes. |
| `WindowedAlbums` | Own responsive rows, virtualizer, measurements, and mounted-card focus transitions. Keep TanStack types here. |
| `AlbumPositions` | Keep bounded route records outside the route-keyed fragment, scoped to the Account. Restore scroll, not focus, on a revisit. |
| `AlbumList` | Remain the full-list renderer for Search and the explicit compatibility mode. |

Do not turn this first component into a generic gallery framework. Artist
adoption is a later measured decision. Keep the shared translator and
lyrics-context behavior described above. Scrolling must not rebuild
complete-catalog labels or playback arrays.
Extend card and favorite selectors such as `.groups li` to cover the
windowed list items as well. Preserve the full-list selectors and appearance;
the shared link renderer alone does not account for wrapper-dependent CSS.

### Links, keyboard access, and full-list mode

Keep list semantics rather than introducing an interactive ARIA grid.
The windowed container is a named `role="list"`; row wrappers are
presentational, and cards are `role="listitem"` with their one-based
`aria-posinset` and full filtered `aria-setsize`. Each card keeps an ordinary
anchor. Use valid wrapper markup rather than inserting row `div` elements directly
into a native `ul`. These attributes describe position; they do not make
unmounted cards available to screen-reader browse commands.

Mounted links stay in logical album order and remain ordinary tab stops.
Tab entry from before the gallery reaches the first album; reverse entry
from after it reaches the last, even when the page is scrolled midway.
This matches the complete list and makes reversing the entry key exit
immediately. Both boundary rows stay mounted for this reason.

Tab and Shift+Tab from an album target the adjacent album in the complete
filtered order, not the next mounted DOM sibling. Let the browser handle
the move normally only when that logical neighbor is mounted;
when the next album is absent, prevent that one Tab move, mount its row,
then scroll and focus its link after commit. At the first and last album,
leave Tab to move outside the gallery normally. Do not intercept modified
link activation or introduce arrow, Home, End, or Page key bindings.
Existing player shortcuts retain their ownership.

Pin the row containing actual DOM focus even when the user scrolls far
away; render pinned and visible rows in logical order. A pending focus
request records album identity and data generation, not just a row index.
Cancel it when the route, filter, Account, or requested album changes,
or when the user moves focus elsewhere. Preserve focus across row regrouping
only if it was inside the gallery; passive updates must not steal focus.
If another Tab arrives before the pending target commits, advance from
that target in the requested direction, not from stale DOM focus. Resolve
each target against the current array. Reaching an outer boundary first
commits and focuses the endpoint; the next Tab exits natively. A generation
is a counter changed when the ordered album identities change.
Route or Account changes replace the gallery and discard its pending work;
content-only updates do not discard a valid request.

The **Reading mode** toggle sits beside the album count above the grid. It
stays available regardless of scroll position but is omitted when the browser
already renders the full list because it cannot measure a window. A checkmark
and `aria-pressed="true"` mark the full-list mode; pressing again restores
windowing. The label and button stay the same. The help button explains the
mode for browser Find and screen readers and notes that large lists may be
slower. Activation keeps focus on the toggle rather than restoring a distant
album anchor.
Passive revisits restore the saved mode and anchor. Do not detect assistive
technology or change modes automatically.

Full-list mode is both an accessible reading option and a reversible
fallback, not the default for large catalogs. Its selection follows the
same bounded route memory as the anchor. Search continues covering all
albums in either mode, and native browser Find is not intercepted.

### Position, updates, and failure boundaries

`CurrentView` currently keys its child fragment by route, and `useRoute`
follows hash changes without a gallery position store. Keep the new
position records above that keyed fragment, not in a disposable album card
or global persistent storage.

Remember at most eight Albums-route records in least-recently-used order,
keyed by `hrefOf(route)` for the Albums route, including the artist filter.
Clear them on Account change or sign-out. A revisit restores that route's
most recent anchor and mode; exact per-history-entry positions and restoration
across a page reload are outside this component.
Browser Back, an album page's Albums link, and the navigation-rail link all
restore that same record. An entry is fresh only when no record exists.
Revisits never restore DOM focus; the navigation control keeps it.

| Event | Intended result |
| --- | --- |
| Fresh Albums entry, including a direct page load | Show the first rows without waiting for every card or cover to load. |
| Leave and revisit the same Albums route | Mount the saved anchor's row and restore its viewport offset; unrelated routes do not move. |
| Resize, zoom, font load, or rail change | Recalculate geometry and preserve the visible album anchor where space permits. |
| Metadata, favorites, language, or lyrics update | Keep mounted contents current; newly mounted cards read the latest data. |
| Anchor album removed or renamed | Try its identity first; otherwise use its saved index, clamped to the new filtered array. This is a positional fallback, not inferred identity. |
| Focused album removed | Focus its surviving neighbor, or the gallery heading when empty, only if the removed card held focus. |
| Filter change | Use that filter's own position record, or start at its beginning; never reuse another filter's row index. |
| Empty list | Preserve the existing empty state, with no virtual rows or mode button. |
| Initially zero-width or hidden gallery | Retain a non-collapsed loading frame and wait for positive width; do not build the full catalog as a measurement fallback. |
| Unavailable measurement support, such as no `ResizeObserver` | Use the existing full list; no silent empty gallery or retry loop. |

Album identity uses the folded artist-and-album key used for catalog grouping.
Use that identity for React card keys too, independently of row indexes.
Store an index only as a deletion fallback. Regrouping can still remount cards because their
parent row changes; explicitly restore any retained focus. Row keys follow their grouped album identities, so stale sizes cannot be
assigned to unrelated rows. Width or row-height changes clear measurements
through `virtual.measure()` without replacing same-column row elements.

Record the anchor while Albums is active, not only during unmount, when a
hash navigation may already have moved the browser. Pause recording until
positive geometry is available and pending restoration has settled or been
canceled. Native `scroll` events during height changes or hash restoration
must neither cancel restoration nor overwrite the saved anchor.
Before recording, compare the gallery and sizing probe with the measured
geometry. A scroll callback can observe changed CSS before the resize observer
updates the rows; keep the last settled anchor during that interval.

Apply restoration only to the active Albums generation after its target
row is mounted. Allow one measurement correction, then stop. Explicit user
scroll intent (wheel, touch, scrolling keys, or scrollbar pointer interaction)
or a new user focus action cancels pending restoration; programmatic scroll
events alone do not. Do not change global `history.scrollRestoration` or
rewrite unrelated history state.

Back, Forward, and user interruption are verified. If a route-local correction cannot reliably avoid
browser scroll races, stop for design review rather than adding global
router or history ownership.

Cover error state currently lives in `Cover`, so remounting may retry a
failed image. A single retry when the user returns to an unmounted card is
allowed, consistent with reopening the current gallery. An automatic retry
loop while stationary, or repeated visible flicker, blocks retention.
Exercise both cases; a new cross-card failure cache needs another design
review rather than being added silently.

### Evidence and acceptance

Behavior comes before timing. Keep old full-list tests for Search and
compatibility mode; replace the default Albums all-mounted assertion with
bounded mounting and complete-catalog reachability checks. Do not weaken
content, link, favorite, or playback assertions.

- [x] Compare every album's identity, text, cover reference, and destination
      with the full-list baseline by scrolling through the entire catalog.
      Timing samples check viewport parity separately, outside traversal work.
- [x] Verify first and last albums, a partial final row, empty and one-row
      lists, artist filtering, and Play/Shuffle's complete existing order.
- [x] Exercise forward and reverse Tab across unmounted boundaries, entry
      and exit, rapid repeated keys, pointer-scrolling with a focused card,
      removal during a pending move, and modified link activation. Enter
      a scrolled gallery from both sides and immediately reverse direction.
- [x] Verify metadata, favorite, locale, lyrics-only, and cover updates both
      while mounted and after scrolling away and back.
- [x] Check Back/Forward, fresh route entry, filter changes, Account changes,
      resize, rail width, enlarged text, and interrupted restoration.
- [x] Preserve desktop/phone, light/dark, reduced-motion, focus-outline,
      hover-shadow, and cover geometry without overlapping or clipped rows.
- [ ] Complete an actual screen-reader interaction review.
      Automated list-position and full-list checks are not a substitute.
      The maintainer accepts shipping while this manual review remains outstanding.
- [x] Demonstrate bounded DOM and no steadily growing listeners or retained
      detached cards after repeated end-to-end scrolling.

Use existing Vitest and Playwright tooling. Unit tests cover row grouping,
identity changes, and pending-focus cancellation. Browser tests cover real
measurement, scrolling, focus, and route behavior. All browser automation is
silent and headless, with synthetic data and no household service access.
Any interactive assistive-technology review is arranged separately.

Before implementation timing, register fixed production baseline and
candidate hashes, fixtures, viewport sizes, buffer, cache policy, and host-load
limits. The primary case is settled Albums navigation with the existing
7,000-track varied-duration fixture. Require seven alternating pairs,
at least six improvements each in content, scripting, and frame opportunity,
paired content savings
of at least 20% and 20 ms, and at least 10% paired savings to the first
useful frame opportunity. These are proposed retention thresholds, not
predicted gains or CI timing assertions.

Content readiness means all cards intersecting the initial physical viewport
`[0, window.innerHeight]` have the correct links and text at their expected
positions without overlap. Apply the same definition to both builds;
one inserted link or the mode button is insufficient. Measure its following
frame opportunity separately. Cover bytes need not have arrived: the
existing square placeholders must already be correctly sized.
DOM readiness and frame opportunities are not exact pixel presentation,
field INP, or physical-phone performance.

Use small, medium, full-album, direct-entry, Artists, and Search controls.
Investigate control regressions exceeding both 10% and 5 ms; direct entry
uses a 20 ms floor. Confirm suspected regressions in a preregistered
seven-pair follow-up, keeping both cohorts. Measure scripted rapid scrolling,
playback input response, and post-scroll mounting separately, so a faster
opening cannot conceal worse interaction. Choose scrolling thresholds
with the baseline trace before candidate tuning, and freeze them before
retention runs. Playback input uses the same repeatable 10% and 5 ms control
bar; post-scroll mounting and blank-frame limits require an explicit
baseline-derived threshold before tuning. A repeatable small-catalog
regression fails retention too; a new small-list bypass requires measured
evidence and design review, not an exception after seeing final results.

Retain only after independent design, implementation, evidence, and
merge-readiness reviews. Failed behavior gates block retention even when opening
is faster. If the gain is too small or scrolling regresses, keep the current
renderer rather than expanding scope. This component has no hidden rollout
flag. The maintainer approves the default with the remaining manual
screen-reader review risk explicitly accepted. This approval does not establish
assistive-technology usability or replace current-revision CI.
This component does not authorize deployment or replacement of the household preview.

### Windowed measurements

Separate production builds use identical backend code and pinned dependencies on
one four-core hosted Linux runner, with headless Chromium at 1280 by 844.
Only the local-file plugin is enabled over a disposable synthetic catalog.
Each invocation has an unrecorded warmup, fresh browser contexts, and
alternating baseline and implementation samples. No build runs during timing.

The primary catalog has 7,000 tracks with varied durations and 3,262 albums.
Seven paired samples open Albums from a settled Library. The content measure
checks that the initial viewport's expected cards contain text and links
at the correct positions; it includes that bounded layout check. It is not
the single-link insertion measure used in the earlier full-list experiments.

| Albums measure | Baseline median | Implementation median | Median paired saving |
| --- | ---: | ---: | ---: |
| Click to viewport content | 264.9 ms | 48.6 ms | 221.2 ms (82.1%) |
| Click to frame opportunity | 312.2 ms | 50.6 ms | 265.8 ms (84.0%) |
| Scripting | 145.9 ms | 31.4 ms | 118.8 ms (78.9%) |
| Initially mounted cards | 3,262 | 22 | — |

Every primary content, frame, and scripting pair improves. Columns are
separate medians; subtracting them need not give the median paired saving.
The complete-list mode's text, image references, and destinations match
the baseline digest. The windowed traversal checks every album separately.

The same runner covers smaller and differently grouped catalogs. A
1,906-track catalog with 885 albums saves a paired 56.8 ms of content time;
grouping that track count into 164 full albums saves 5.1 ms. The 210-track,
93-album control instead costs 1.1 ms more content time, below the control
bar, while its frame opportunity improves by 5.6 ms. Direct entry to Albums
saves a paired 239.4 ms; that control is not a general Library-startup claim.

Artists stays nearly unchanged. Search keeps its complete list and includes
the normal input debounce in its readiness measure. Its initial control
costs a paired 25.2 ms (16.4%) more scripting, crossing the investigation bar,
although content and frame changes are below 3%.
A separately specified seven-pair Search follow-up on another four-core
Linux runner costs 2.4 ms (1.5%) more scripting, 5.1 ms (1.0%) more content
time, and 3.5 ms (0.6%) more frame time. It does not repeat the threshold
regression. Both Search cohorts remain in the evidence; their absolute
timings are not compared across runners. No Search improvement is claimed.

Scripted jumps across the complete gallery and back have median per-sample
95th-percentile frame gaps of 33.4 versus 16.7 ms. Local row-coverage checks
find no uncovered or overlapping viewport areas at the sampled frames, and
no additional settling frames are needed. These are DOM and animation-frame
observations, not proof of exact pixel presentation or physical-wheel latency.
Separate repeated-scroll checks show no growth in collected DOM nodes or
listeners after garbage collection.

The playback control uses real silent audio and verifies clock advancement
and three volume decreases. Median input-to-frame opportunity is 331.4
versus 329.7 ms, a paired 1.7 ms difference: this does not establish a
meaningful playback-input improvement. Playback scroll gaps improve from
116.7 to 83.4 ms without uncovered ranges.

The complete matrix's observed load is 0.82–1.93, with zero CPU steal and
baseline reference ratios within 4%. The follow-up also meets the load,
steal, parity, and reference gates. Shared-Mac diagnostics and the incomplete
hosted attempt are not substituted for this complete matrix. Performance
retention is approved. Manual screen-reader review remains outstanding under
the maintainer's accepted risk; current-revision CI still gates the new default.

## Further investigations

Investigate browser work between the track response and the first playable
song before assuming bundle size is the largest startup opportunity.
Existing unfinished bundle work must not be overwritten.

Artist suggestions use selected search groups; the behavior and measurements
belong to [Web client](Web%20client.md#selective-search-computation). Unchanged queue contents are
handled by [Playback](Playback.md#queue-rendering-during-playback).

Further playback and scrolling work needs its own profile before adding
caches or changing state ownership. Preserve current values and callbacks.
Keep the startup event stream connected: delaying subscription can miss
catalog changes between the initial read and subscription.

Pagination is a separate architectural decision. Search, sorting,
grouping, counts, and Play all must continue to operate on the whole
catalog, not just the visible window.

## References

- [CSS content visibility](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/content-visibility):
  `auto` preserves find-in-page and keyboard focus, unlike `hidden`.
- [Intrinsic block size](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/contain-intrinsic-block-size):
  reserve space while content is skipped.
- [CSS containment](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/contain):
  paint containment clips descendants outside its boundary.
- [Optimize long tasks](https://web.dev/articles/optimize-long-tasks):
  splitting functions alone does not yield the browser's main thread.
- [Code-split JavaScript](https://web.dev/learn/performance/code-split-javascript):
  measure both startup and first-use latency.
- [React memo](https://react.dev/reference/react/memo):
  unchanged props are required to reuse a rendered result.
- [TanStack Virtualizer API](https://tanstack.com/virtual/latest/docs/api/virtualizer):
  visible ranges, measurement, stable keys, and scrolling to an item.
- [TanStack React adapter](https://tanstack.com/virtual/latest/docs/framework/react/react-virtual):
  use the window as the scroll container without supplying replacement widgets.
