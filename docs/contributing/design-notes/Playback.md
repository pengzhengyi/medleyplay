# Playback

> [!NOTE]
> **Status: implemented; the iOS lock-screen check is still to do by hand.** This
> note describes how a browser plays a Track: how the core picks a Source and serves its audio, how a compressed zip member is
> prepared, how plays are recorded, and the bare web client that plays them. What
> playback must do is in [MVP](MVP.md#play); how Libraries locate files is in
> [Libraries](Libraries.md).

## Contents

- [Playing a Track](#playing-a-track)
- [Serving audio](#serving-audio)
- [Preparing a compressed member](#preparing-a-compressed-member)
- [Recording plays](#recording-plays)
- [History](#history)
- [Insights](#insights)
- [Availability in the Track list](#availability-in-the-track-list)
- [The web client](#the-web-client)
- [What the API shows](#what-the-api-shows)
- [Testing](#testing)
- [Left for later steps](#left-for-later-steps)

## Playing a Track

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Core
  participant P as Plugin host
  B->>C: POST /api/tracks/7/playback
  C->>P: locate
  alt a file, or a stored zip member
    C-->>B: ready, /api/sources/12/audio
    B->>C: GET /api/sources/12/audio (Range)
    C-->>B: 206, the bytes
  else a compressed member with no cache copy
    C-->>B: preparing, Job 31
  end
```

- **The client asks to play a Track, and the core picks its Source.** Of the
  Track's Sources that are *ok*, oldest first, the core answers with the first
  that is **ready**; failing that, it starts preparing the first that can be
  prepared and answers **preparing**; failing that, **unplayable**:
  - **ready**, with the Source's audio URL and media type;
  - **preparing**, with the Job that prepares it;
  - **unplayable**, with why: *missing*, *offline*, *unavailable*, or *can't
    play*, taken from the best Source the Track has.
- **The audio URL names a Source by its id;** the server never takes a path from
  the client.
- **A request never waits on a Job.**

## Serving audio

- **Only an *ok* Source is served.** A Source that is *can't play*, *missing*, or
  *unavailable*, or whose Library is offline, answers 404; one that must be
  prepared first answers 409.
- **A location comes from the plugin and is checked by the core.** For a folder
  Library the path must be inside the root; for a zip Library, whose root is the
  archive, it must be the root itself. The core opens the path once, without
  following a link and without blocking on a FIFO, then checks the open file:
  it must be a regular file, and the slice must lie inside it. Every byte is
  read from that open file, so nothing swapped in after the check is served. A
  location that fails the check answers 502, so a faulty plugin can't make the
  core serve a file outside a Library.
- **Locations are remembered per Source,** with the device, inode, size, and
  modification time of the file they point into. An audio request reuses a
  remembered location while the open file still matches, and asks the plugin
  again when it doesn't. Safari sends many Range requests per seek, and the
  plugin host answers one call at a time, so asking on every request would make
  every device wait on every other. `locate` has a 5-second deadline.
- **A file that is gone is an ordinary answer, not a failure:** `locate` replies
  *missing*, also for an archive that is unreadable or being rewritten, instead of
  raising, so an unplugged drive can't fault the plugin. The audio request
  answers 404; only a scan marks the Source *missing*.
- **The core serves the bytes itself,** from an open file, an offset, and a
  length: the whole file for a Library file or a cache copy, a slice of the
  archive for a stored zip member. Starlette's `FileResponse` handles Range only
  for a whole file, so the core has one small response for both:
  - `Range: bytes=a-b`, `a-`, and `-n`; with several ranges, the first one that
    is satisfiable, and 416 with `Content-Range: bytes */n` when none is, as for
    any range of an empty file;
  - a header that doesn't parse, or isn't in bytes, is ignored and the whole slice
    is served, as RFC 9110 says;
  - a strong `ETag`, a hash of the file's device, inode, size, and modification
    time with the offset and length, so it never shows a path. `If-Range` with a
    matching `ETag` serves the range, and anything else serves the whole slice;
    `If-None-Match` with a matching `ETag` answers 304;
  - `HEAD` answers the headers alone;
  - `Accept-Ranges: bytes`, `Cache-Control: private, no-cache`, and
    `X-Content-Type-Options: nosniff`;
  - reads happen off the event loop, a chunk at a time, and stop when the browser
    goes away.
- **The media type comes from the Source's own path,** never from the archive
  holding it, by a table in the core: `audio/mpeg` for `mp3`, `audio/mp4` for
  `m4a`, `m4b`, and `mp4`, `audio/flac`, `audio/ogg` for `ogg`, `oga`, and
  `opus`, `audio/wav`, `audio/aiff` for `aif`, `aifc`, and `aiff`, and
  `audio/x-ms-wma`. Any other extension is `application/octet-stream`.

## Preparing a compressed member

- **A compressed zip member is copied into the cache once,** and that copy is
  served. The copy is `cache/sources/<source id>-<version>.<extension>` in the
  data folder:
  - the version is a hash of the Source's fingerprint, or of the size and
    modification time its scan recorded when it has none, so a rescan that sees
    the file change also changes the name;
  - the extension is one from the media-type table, so a member's name can't
    shape a path.
- **The copy is made by a Job** of the kind `cache_source`, with the target
  `source:<id>:<version>`, so two devices asking at once start one Job, and a
  Job for an older version is never handed back. Its program:
  1. finishes at once when the copy already exists;
  2. fetches the member into the Job's working folder and checks the copy landed
     there and has the member's length;
  3. flushes it to disk and moves it to its cache path with one rename, so a
     half-written copy is never served.
- **Old copies are removed:** a cache Job's completion removes the Source's other
  copies, and the server removes copies of Sources that are gone, or of versions
  that are no longer current, when it starts.
- **The cache counts toward the storage limit,** and the
  [policy](MVP.md#enforce-the-policy) removes cache copies first; until that
  step, copies stay.

## Recording plays

- **A play is recorded with a client-chosen id:** `PUT /api/plays/{id}` with a
  UUID, the Track, and when it was played, which the server clamps to no later
  than now. The id is the Account's own: sending it again changes nothing, and
  sending it with another Track answers 409.
- **Recording a play** adds a row to the `play` table (Account, id, Track, time)
  and, only when the row is new, raises the Account's play count for the Track
  and sets its last played time, in the same transaction.
- **The client decides when a Track counts as played,** as Last.fm counts a
  scrobble: once it has been *playing* for half its length or four minutes,
  whichever is first, so seeking ahead doesn't count. A Track shorter than 30
  seconds never counts. Each start of a Track gets a new id, so a Track played
  twice counts twice.
- **Plays wait in an outbox** in IndexedDB until the server accepts them, so a
  play made while the server is unreachable is recorded later.

### How long a play was listened to

- **The page measures each play,** by the same position steps that decide it
  counts, so a seek adds nothing. Only a counted play has a time: listening
  to a song skipped before it counts isn't kept.
- **It sends the time with the play,** then again after each further minute of
  listening, and once more when the listen ends: the next song, a pause, or
  the page put away. A later time goes to `PUT /api/plays/{id}/listened`,
  which answers 404 for a play the server doesn't have, so it never counts a
  play again once that play has been forgotten.
- **The server keeps the longest time sent,** at most the Track's length, so a
  time sent again or late changes nothing. Each Track's state adds up the
  measured time and how many plays have one, so all-time totals outlast the
  plays pruned after 30 days. The totals grow by how much longer a play became,
  in statements that take the write lock before they read the play's earlier
  time, so two devices or a retry can't count it twice.
- **Sends run one at a time from the outbox,** which forgets a play only once
  the time the server has is the time kept, so an answer to an older time
  can't drop a newer one. A killed page loses at most a minute of listening.
- **Moving the music to another device hands its play on,** with the time
  listened, and the device taking it goes on with the same play.
- **Plays recorded before pages measured have no time,** and count their
  song's length, as Insights explains.

## History

- **History lists the songs an Account played,** newest first. The expanded
  queue shows *Up next* and *History* as tabs when they fit, or as options
  in a selector on phones or when the tabs don't fit. Its second row holds the
  limit selector and **More**, where **Clear History** asks for confirmation.
  A song is there once it counts as played, by
  the rule above, so a skipped song isn't; a song played twice is there twice.
  A play a device sends late, after being away, sorts by when it was played.
  Each row shows the cover, the title and artist, and when: *just now*, *12 min ago*,
  *9:14 PM* today, *Yesterday 9:14 PM*, *Mon 9:14 PM* within the week, then the
  date. Clicking a row plays that song now and leaves *Up next* as it is; its
  button adds the song to the end of *Up next*. A song that can't play now is
  grayed, as in the Library.
- **It is the Account's, on every device:** it reads the plays the server
  recorded, so a phone's plays show on the computer. It loads when History
  opens, when the page is shown again, and after the server accepts a play this
  page sends.
- **It shows the last 50 songs,** or as many as its *Keeps the last …
  songs* offers: 25, 50, 100, 250, or 500, saved with the Account's preferences.
- **The server keeps plays a while,** since a play's row is also how a play
  sent again is known and counted once. It forgets a play only once it was
  recorded more than 30 days ago and isn't among the Account's newest 500, so
  the table stays small, and every play of the last 30 days is there for
  Insights. Play counts and last played times never change.
- **Clear** hides every play in History so far, on every device, after a second
  click to confirm. The plays stay recorded, so one sent again still counts
  once, until they are forgotten as above. A play another device sends later
  shows, since it wasn't recorded when History was cleared.
- **History isn't cleared when the server restarts or the page reloads:** it is
  the Account's record, as play counts are, and lasts until cleared.
- **Saving preferences keeps what a page leaves out,** so a page that knows only
  the shortcuts doesn't reset History's length, and the other way round.

## Insights

- **Insights shows what an Account listened to most,** in a tab of its own:
  over the last 7 days, the last 30 (the default), or all time. It shows the
  listening time, plays, and songs played; the top artist and album; the ten
  artists and albums listened to longest, each row filled to its share of the
  first; and the ten songs played most, which play as Library rows do.
- **Listening time is what the page measured** of each play, a whole album in
  one file included. A play from before pages measured counts its song's whole
  length; a whole album in one file, or a song of unknown length, then counts
  its play but adds no time, which its length would overstate many times over.
  The page says how many plays counted their whole song, and how many weren't
  timed.
- **Artists and albums group as the Artists and Albums views do:** names
  compared folded, an album under its album artist or its artist. A Track with
  no artist or no album counts in the totals but isn't ranked.
- **Each period asks the server:** the last 7 or 30 days count the Account's
  plays in that time, cleared ones included, since clearing History hides plays
  without undoing them; all time reads each Track's totals. It asks again when
  the page records a play or is shown again.

## Availability in the Track list

- **Each Track in the list says whether it can play now:** *ok* when one of its
  Sources is *ok* in a Library that is online, otherwise the best of *offline*,
  *unavailable*, *missing*, and *can't play*. The client grays out a Track that
  isn't *ok*, or whose media type its browser can't play.
- **Availability is a hint for the list;** the playback request decides.

## The web client

A bare page: enough to sign in and play music on every device. The song table
and the full views are in [Web client](Web%20client.md).

- **Built with what the project already has:** React with `useReducer`,
  `fetch`, and the platform's IndexedDB, with no new dependencies. The page is
  served over plain HTTP on the LAN, which isn't a secure context, so it uses no
  API that needs one: ids come from `crypto.getRandomValues`, not
  `crypto.randomUUID`.
- **The core serves the client:** `npm run build` in `web/` writes it into the
  Python package, in `src/medleyplay/web/client`, which Git ignores and the
  package includes. The server serves it with Starlette's `StaticFiles` at `/`;
  any other path outside `/api` answers the page, unless it names a file, such
  as `/favicon.ico`, and a path under `/api` that matches no route answers a
  JSON 404. The page is served `no-cache` and its
  hashed assets as immutable. Without a built client, `/` says how to build it.
  During development, Vite serves the client and forwards `/api` to the server.
- **Signing in:** the page asks `GET /api/me`; a 401 shows the sign-in form, and
  a server with no Accounts yet shows the first-run form for `POST /api/setup`.
  Any 401 later returns to the sign-in form.
- **The Track list** shows title, artist, album, and duration. Clicking a Track
  queues the whole list and plays from that Track, so the Tracks before it count
  as played: *Previous* reaches them, and *Repeat all* starts over from the
  list's first Track. *Play next* and *Add to queue* put a Track in the queue
  without interrupting.
- **Play and Shuffle** above a view's songs queue every song in it that can play:
  *Play* in the table's order with shuffle off, *Shuffle* at random with shuffle
  on. The queue then holds only that view, so *Repeat all* on an album plays the
  album again; the repeat mode itself is kept.
- **Three orders** play the Library, and each queues its Tracks in *units* a
  shuffle keeps together, in order:

  | Order | Where | Plays | A unit is |
  | --- | --- | --- | --- |
  | The Library's | The Library's Play and Shuffle | Each item in its place, a split file as its songs | A split file's songs |
  | By album | Albums, and the Library's carets | Each album whole, in disc and track order, the albums as listed | An album: its album artist and name, as Albums groups it |
  | By song | The Library's carets | Every song; an album in one file, not split, is left out | None |

  Other views, an artist's or a Playlist's, play their songs as listed, each on
  its own. A unit is the entry's `unit`, such as `file:9`; entries side by side
  with one unit shuffle as one, whether Shuffle queued them, shuffle was turned
  on later, or a Track was clicked while shuffled. A queue saved without units
  shuffles as it did.
- **A song in Up next plays when clicked:** anywhere on its row but its handle
  and *Remove*, or its title pressed, it plays now from its start, as *Next*
  would reach it; the songs before it count as passed. An album's row plays from
  its first song queued.
- **The album playing lists its songs** from its mark beside the title, pointed
  at, focused, or pressed: those played, the one playing and how far, and those
  to come, each led by its heart to favorite it. Click or tap outside the list
  and its mark to close it. It also closes when the mouse or focus leaves it,
  or when Escape is pressed. The list opens above or below the mark, where it
  fits. If neither side fits the full list, it uses the side with more room and
  scrolls. The seek bar's card of the same songs follows the pointer.
- **Up next names an album's songs:** two or more songs of one split file in a
  row show under a row with the file's name and where they start in it, such as
  *3 of 11*. It folds them away, and its *Remove* removes them all; each song
  still moves and goes on its own. The row is worked out from the queue, which
  holds only its entries.
- **In the full Up next list,** one icon expands or collapses every
  album group without changing playback. It appears only when the queue has
  an album group. If any group is collapsed, the icon expands all groups.
  In both sizes, the **Clear Up next** icon removes upcoming songs without
  stopping the current song. The controls fit beside the tabs and wrap together
  if there is not enough room.
- **Play modes** are two controls, as in most players: *Shuffle*, on or off,
  and *Repeat*, which cycles through off, all, and one. In order is both off.
  - **Turning shuffle on** puts what plays next in random order. What played and
    the Track playing keep their places, so *Previous* still goes back through
    them. The queue remembers its own order.
  - **Turning shuffle off** puts the queue back in its own order, with the Track
    playing in its own place, and plays what follows it there; an entry heard
    while shuffled may follow it again. A move made while shuffled lasts until
    then.
  - **While shuffled,** clicking a Track plays it, then every other Track of the
    list in random order. *Play next* still plays next, and *Add to queue* still
    adds at the end; each takes the same place in the queue's own order.
  - **Repeat all** plays the first entry again after the last, in the same
    order, shuffled or not. *Next* past the last entry does the same, under
    *Repeat one* too, and turning repeat on for a finished queue starts it over.
  - **Repeat one** starts the Track again when it ends. *Next* and *Previous*
    still move through the queue.
  - **Starting a Track over is a new play,** whether *Repeat one* or *Previous*
    started it.
  - **The Repeat button names its mode,** such as *Repeat: all*, and a status
    message says each change, since a label that changes on a focused button
    isn't always read out. *Shuffle* is a toggle button.
  - **Both modes are saved with the queue.** A queue saved before play modes
    existed restores in order; a saved order that doesn't hold exactly the
    queue's entries is dropped.
- **The queue** lists what plays next. On touch screens, swiping over the
  handle scrolls the queue. Hold the handle until the row lifts, then drag to
  reorder. The mouse and pen can drag after four pixels of movement. From the
  keyboard, Space picks up the Track, the arrow keys move it, and Space drops
  it; a screen reader hears each step. A song's **More actions** menu also
  moves it to the top, up or down a place, or to the end of *Up next*. A move
  counts songs inside folded albums and leaves current playback alone. The
  same menu removes an individual song; an album row can still remove all the
  songs in its group at once. The queue uses dnd-kit's sortable list and keeps
  its order in a pure reducer.
- **How long the queue plays** shows in the full *Up next* list, as *12 songs, 48 min*, in
  the words the views use for their length. While it plays on to its end, with
  repeat off, it adds when that is on the clock, with the day once it isn't
  today: *ending around 4:30 PM*, or *ending around Wed 2:12 AM*. A week or more
  away, it gives no time. The words are the client's own, as its other words
  are, with the time from `Intl.DateTimeFormat`. Moment and Day.js were set
  aside, as their *humanize* rounds to one unit (*2 hours* for 1 hr 42 min).
  `Intl.DurationFormat` is the one to take once the client speaks more
  languages than English.
- **A sleep timer** sits in the *Up next* header. When minimized, the header
  holds the timer, **Clear Up next**, and **Expand queue**. The moon offers *15 minutes*,
  *30 minutes*, *45 minutes*, *1 hour*, or *2 hours*. Once set, the moon is filled.
  Its tooltip and menu show the time left against the chosen duration, as
  *28 min left of 30 min*. The menu offers *Turn off the timer*. When the time
  is up it pauses whatever plays; nothing playing, nothing changes. It lives
  in the page, so reloading turns it off, and a browser may run a hidden page's
  timer up to a minute late.
- **The look** is Pico's jade theme under the client's own palette, with
  Phosphor's icons in the weight each control's prominence calls for: filled for
  play and pause, regular for the rest, light for a row's actions. The page
  follows the system's light or dark scheme unless a browser chooses one in the
  header's theme switch, which it remembers. When touch is available, even
  with a mouse connected, row actions and the seek thumb stay visible. The
  primary playback controls have larger targets without larger icons. The
  open queue and the page's bottom padding follow the player's measured
  height, including when its controls need another line. Now Playing scrolls
  when its contents are taller than the window, so the controls stay reachable.
- **The player** shows the Track, shuffle, previous, play and pause, next,
  repeat, a seek bar, the volume, and the time.
  - **Under the title, the song's artists and its album are links** to their
    pages (*周杰伦, 费玉清 — 叶惠美*), each artist to its own page by its id, as
    Now Playing's names are. A file that is the album itself leaves the album out.
  - **One persistent `<audio>` element;** the next Track swaps its `src`, so
    autoplay keeps working on iOS after the first tap.
  - **The next Track is asked for ahead of time,** once the current one loads,
    and again whenever what plays next changes, so the `ended` event only swaps
    `src` and plays: iOS may suspend a locked page during a network round trip.
    Asking ahead also starts preparing a compressed next Track.
  - **Whole files advance on the `ended` event.** A song inside a split file
    advances at its own end. If playback is already inside the next contiguous
    song by the time the player handles the boundary, it keeps that
    position instead of repeating the opening, even if it paused to wait for
    the playback answer. Pressing **Next** still starts the queued song from its
    beginning.
  - **The seek bar is the client's own slider,** not a range input, whose
    thumb width shifts where a click lands. The time comes from where the pointer
    is on the bar. Hovering shows that time over the pointer; a click seeks there
    at once; a drag follows the pointer, with the Track playing on undisturbed,
    and seeks once where it is let go. A vertical swipe on a touch screen
    can scroll rather than seek. An interrupted gesture or a second finger
    does not commit a seek. The arrow keys move five seconds, Page Up and Page
    Down a tenth of the Track, and Home and End to either end.
  - **The bar stays where it was sent** until the audio reports a position
    within a second of it, or for two seconds at most, so it never jumps back
    before moving on. Between the audio's few position updates a second the bar
    glides, unless the system asks for reduced motion.
  - **While an album of songs plays, the bar spans the album,** in the player and
    in Now Playing alike, and the time beside it is the album's. It is split into
    one segment a song, each filled as far as it has played. The segment under
    the pointer lights up, the tip names its song, and a card of the album's
    songs shows over the pointer with the song under it ringed. It stays a moment
    after the pointer leaves the bar, and a strip spans the gap, so the pointer
    can move up onto it; there it holds still, and a song chosen on it plays.
    Pressing on the card never seeks. Its songs are for the pointer: the album's
    mark lists the same songs for the keyboard, so Tab passes the card by.
  - **The volume** steps a tenth with each of its buttons, and its bar sets it
    once let go. Each browser keeps its own. On iOS, where only the device sets
    the volume, the control doesn't show. In Now Playing, **Up next** sits
    on the left and **Lyrics** on the right. The volume slider stays centered
    and gets its own row when the three controls don't fit together.
  - **Previous** restarts the Track after its first three seconds, and goes to
    the previous Track before that.
  - **A Track that is preparing** shows *Preparing*; the client polls its Job,
    every second and then every three, stops at any final state, and asks to play
    again when it succeeds, at most three times. One that fails, is cancelled, or
    can't play shows why, and *Next* skips it.
  - **An audio error** asks `GET /api/me`, so an expired session returns to the
    sign-in form.
- **Media Session:** the Track's metadata; the play, pause, previous, next, and
  seek-to actions, without seek-backward and seek-forward, which iOS would show
  in place of previous and next; `playbackState`; and `setPositionState` when the
  position jumps or the Track loads, only once the duration is known. *Play* and
  *pause* each ask for a state, not a change, since the system may send *pause*
  once per earbud taken out.
- **A change of audio devices pauses** (`devicechange`), so taking out earbuds or
  unplugging headphones doesn't play on through the speakers. Any device counts,
  a microphone or a camera too, since telling outputs apart needs microphone
  permission. A plain-HTTP page has no devices to follow, and Safari reports them
  only to a page allowed the microphone; there the system's *pause* does the work.
- **The queue and the current position are saved in IndexedDB,** best effort. A
  restored position is applied, paused, once the Track's metadata loads; when the
  browser can't save, or has cleared it, the page starts with an empty queue.

### Explicit selection lookups

> [!NOTE]
> **Implemented.** Start an explicit selection's playback lookup before rendering
> its queue change. The playback effect still owns the audio element.

#### Goal and boundaries

Reduce the delay after choosing an arbitrary song in an existing queue or a
new list. The authenticated playback API remains the authority for its Source,
availability, media type, and segment bounds. Do not infer a playback answer
from a shared album or reload audio that the player already reuses.

The early path covers `playAt`, `playNow`, and a valid selected entry in
`playList`. Automatic advancement, `playAll` (shuffled or not), restoration, and handoff
keep their existing effect timing. Queue generation, shuffle semantics,
persistence, preparation polling, and play counting are unchanged.

[React runs effects after a commit](https://react.dev/reference/react/useEffect#parameters),
although an interaction's effect may run before paint. Starting the lookup
in the existing selection command lets network work overlap that commit;
switching to a layout effect would still wait for rendering.

```mermaid
flowchart LR
    Select[Explicit song selection] --> Lookup[Start playback lookup]
    Select --> Queue[Dispatch existing queue action]
    Queue --> Commit[React commit]
    Lookup --> Answer[First response]
    Commit --> Effect[Playback effect]
    Answer --> Effect
    Effect --> Audio[Load or seek the existing audio element]
```

#### Ownership and safeguards

| State | Responsibility |
| --- | --- |
| Latest selection lookup | Keep one entry key, canonical Track snapshot, first-response outcome, and audio-start permission until the next queue commit. |
| Pending next-song lookups | Count in-flight background requests by Track id, without caching more answers. |
| Existing prefetched answers | Continue to supply completed, valid ready answers. |
| Playback effect | Validate the selected key and metadata, handle preparation/errors, and change audio only for the current load. |

Do not start another early request when a valid ready answer exists or a
next-song lookup for that Track is still pending. In those cases, keep the
existing effect path. This avoids changing background-request failure and
retry behavior merely to gain a few milliseconds.

An early request records success or failure without throwing from the command
or leaving an unhandled rejection, even when another selection replaces it.
Read its Track snapshot from the player's committed `tracks` map, not the
object supplied to `playNow` or `playList`. The effect consumes it only for
the matching entry key and unchanged segment metadata.
Different entries for the same Track remain different plays. Selecting the
current entry still seeks directly; an unknown entry starts no early lookup.

The record is single-use, not an answer cache. The playback effect takes and
clears it, matched or not. A following effect on the queue clears it even when
the commit keeps the current entry key, so a canceled selection cannot be
reused by a later Next. Explicit queue replacement clears it even if React
returns to the same queue object without committing. Unmount clears it too.
Repeated selection of the same entry before commit reuses the record only
when its Track snapshot and audio-start permission still match.

Capture the audio-start epoch and whether local audio is enabled at selection
time. A selection made while disabled starts no early lookup and cannot
autoplay merely because Client mode is enabled before the commit.
Disabling local audio while
the lookup is pending must still prevent an automatic start, including a
Remote-to-Client round trip before the render commits. Preserve the existing
stale-load checks; never start listening or report a play in the request helper.

Audio-start permission governs autoplay and errors from `audio.play()`, not
lookup or preparation errors. A failure for the current load must still be
reported, and an expired session must still sign out, after a Remote-to-Client
round trip. Playback-effect cleanup invalidates its load on replacement and
unmount, so a late response cannot play detached audio or report stale errors.
Unmount also pauses the owned audio element.

Keep command callbacks stable as elapsed time changes. Read queue and Track
snapshots through refs updated in a layout effect, not by writing refs during
render. Pending-prefetch suppression only avoids an extra pre-commit request:
if that prefetch is still pending after commit, the existing effect may make
its own request; if it has become ready, the effect consumes the ready answer.

Only explicit commands start early work: no hover, focus, whole-album, or
whole-library prefetch is added. A selection superseded before commit may
already have sent its request, and the server may already be preparing it;
its stale answer must not change audio.

#### View work during playback

Playback updates also render the visible song rows. A closed song menu needs
only its trigger; constructing its hidden items repeats translations and
lookup-eligibility queries while playback callbacks need the main thread.

`TrackMenu` retains its trigger and Download details state. A private
`TrackMenuItems` component inside the existing Radix menu content builds the
items only while that content is mounted. It receives the latest Track and
actions, including changes made while the menu was closed. Keep Radix's
Root, Portal, and Content structure, exit animations, focus restoration, and
modal container unchanged. Download details must remain open after selecting
its item closes the menu.

This avoids unnecessary rendering without deferring queue commands, changing
audio ownership, or retaining old callback closures.

The Library's song table uses React's default shallow memoization. Playback progress,
duration, and lyrics updates do not redraw unchanged rows. The Library forwards
event callbacks through a ref updated after commit, so a row's actions still
invoke the latest handlers. Lookup eligibility, lookup status, downloads, and
album availability remain reactive reads; changing those inputs redraws the
table. The playing marker and catalog changes also redraw it immediately.

The table derives its Play all list from the pre-expanded row model and the
current nested song map, reusing it until either changes. Sorting, filtering,
grouping, availability, and segment changes update that list; folding a group
does not remove its songs from playback. Library header totals depend on catalog
items, the song map, and language, not playback progress. Keep the empty Library
element stable so it does not defeat shallow memoization.

#### Acceptance

- [x] The lookup starts inside the selection command, before React commits.
- [x] The effect reuses that first response, without a second selection request.
- [x] Ready and pending next-song lookups retain their existing behavior.
- [x] Superseded selections, changed boundaries, failures, duplicate Tracks,
  current-entry seeks, and disabled local audio retain their safeguards.
- [x] Canceled same-key commits discard their selection record; unmount and
  audio-mode changes cannot start stale audio or suppress a current lookup error.
- [x] Closed song menus do not build their items or query lookup eligibility;
  opening them uses current data and preserves navigation, focus, and dialogs.
- [x] Playback-only updates reuse the unchanged song table and catalog-derived
  lists; actions stay current and data, filters, segments, and language still
  update the view.
- [x] Paired production measurements show a repeatable benefit, without
  slowing warm Next or increasing post-action memory materially.

Use public player tests for request timing and media behavior, with controlled
promises rather than sleeps. Retain existing preparation, restoration, and
album-boundary tests. Compare separate production builds on one quiet runner
with synthetic local audio, comparing source switches and same-source segment
seeks whose answers have not been prefetched. Record request start, server timing,
response/body timing, and browser media readiness separately. Do not require a
new `playing` event for a same-source seek or claim to measure physical speaker
audibility.

Use five alternating baseline/candidate pairs per source-switch and same-source
case at 7,000 Tracks, with warmup separate and every measured sample retained.
Require at least 50% median paired reduction in both lookup-call and native
request-start delay for both cases. Request instrumentation must not delay
network dispatch until rendering finishes. Require at least 20% median readiness
reduction for same-source seeks and at least 35 ms for source switches, with every
readiness pair improving.
The source-switch floor reflects its longer, unavoidable media-loading work.
Warm Next and frame opportunities may not regress by more than 5% or 15 ms,
whichever is larger. Post-action retained memory may grow by at most 5% of the positive
baseline footprint or 2 MiB, whichever is larger. Use the existing quiet
four-CPU runner protocol and keep profiles separate from timing samples.

### Queue rendering

> [!NOTE]
> **Implemented.** Reuse unchanged Up next row content to let queue changes
> reach the player sooner. The complete queue and every unfolded row remain present.

#### Goal and scope

Queue updates keep sortable positions current while reusing the content of
entries that remain queued. Switching songs does not require repeating their
translation, menu, and visual work. Generating the shuffle order is small
compared with mounting and updating a large list of sortable rows.

The renderer does not change queue generation,
shuffle, repeat, persistence, device handoff, playback loading, or dependencies.
It does not postpone the queue update or show stale interactive rows. Browser
Find, screen-reader navigation, folding, and dragging keep the complete list.

#### Components and updates

| Component | Responsibility |
| --- | --- |
| `QueueContents` | Own shared translations, stable commands, sortable identities, and current entry positions. |
| `QueueItem` | Keep the sortable hook, row click, drag handle, and transform current. |
| `QueueItemBody` | Reuse the cover, kind mark, title, artist, and menu while their inputs are unchanged. |
| `QueueItemMenu` | Own local open state and keep the Radix root and trigger. |
| `QueueItemMenuContent` | Read current positions from a private context only while the menu is open. |
| `AlbumRow` | Keep its grouping and controls, using the shared translator. |
| `useReorderSensors` | Keep configuration and descriptors stable without sharing active sensor instances between lists. |

`QueueItemBody` uses the default `React.memo` comparison. The sortable hook
stays outside that body: changes to `SortableContext` still update its consumers
even when their component is wrapped in `React.memo`. No additional DOM wrapper
changes the row's grid or accessible structure.

`QueueContents` reads the translator once. Static labels are computed once per
translator; labels containing a Track title are computed again only when that
title or translator changes. `KindMarkWithWords` uses the shared translator
and receives the availability of lyrics through its existing context. A language
or metadata change still updates the row immediately.

The player's `playAt` function changes when the current entry changes. To keep
that change from invalidating every row, `QueueContents` keeps its latest
commands and positions in a ref updated by `useLayoutEffect`. Stable handlers
read that ref only when invoked. They forward the entry key to the current
player and record moves from the current position map. They neither capture an
old player nor change the player's own loading logic. No ref is updated during
render, and no effect-only callback is used as an event handler.

Sortable identifiers are reused while the shown entries are unchanged. Opening
or closing a menu must not create a new sortable item array and repeat the
per-row array work. Sensor options must also keep their identity:
`useReorderSensors` supplies read-only configuration objects to each list's
hooks. Stable item identifiers alone do not prevent drag-context updates when
the sensor descriptors and their activation handlers change. The pointer,
touch, and keyboard settings stay the same; active sensor instances remain
owned by their list.

```mermaid
flowchart LR
  Q["Complete upcoming entries"] --> S["Sortable row and handle"]
  S --> B["Reused row content"]
  C["Latest committed commands"] --> E["Entry-key event handlers"]
  E --> B
  Q --> M["Current entry positions"]
  M --> O["Open menu content"]
  B --> O
  L["Language and Track metadata"] --> B
```

#### Menu state and boundaries

Each menu owns its open state. Opening it does not trigger a render of
`QueueContents` or read the other queued Tracks again. `QueuePlacesContext` provides the complete
position map, including folded songs; only the open `QueueItemMenuContent`
consumes it. The content derives its current position and final destination
from that map. Closed menus do not subscribe to `QueuePlacesContext`.

The Radix root and trigger stay mounted when the menu closes. Only the portal
and its items depend on the local open state, preserving keyboard activation,
Escape, focus return, and dismissal when another menu opens. Removing or
folding away the row unmounts its menu, so bringing it back does not reopen it.
Duplicate Tracks remain distinct: rows use entry keys, and commands receive
those keys rather than Track identifiers. Existing move announcements and
focus restoration remain owned by `QueueContents`.

#### Acceptance and retention

- [x] Unchanged row content is not recomputed when Next or an Up next click
  changes its position; a newly queued row and changed metadata still render.
- [x] Title and row-body clicks play the exact entry, including duplicate Tracks.
- [x] A selected local or remote player's latest commands receive every action.
- [x] Open-menu move destinations stay correct through queue changes; closed
  menus do not build their items.
- [x] Keyboard opening, Escape, focus return, move announcements, and pointer,
  touch, and keyboard dragging keep their behavior.
- [x] Language and lyrics updates remain live; split-file folding, removing a
  group, missing metadata, and empty queues keep their behavior.
- [x] Paired production measurements meet the retention gates below without
  missing rows, page errors, or IndexedDB errors.

Focused component tests cover these behaviors and instrument expensive child
renders to check reuse without timing assertions. Browser checks exercise
native clicks, menus, focus, and dragging at desktop and phone widths, in both
themes. Existing queue and player tests remain the behavioral contract.

Performance comparisons use separate baseline and candidate production builds
on the same quiet hosted runner, with alternating orders and an unrecorded
warmup pair. Measure five pairs per action with 1,906 Tracks and three with
7,000. Cover nearby and far Up next clicks, Next with and without a ready
prefetch, Play next, Shuffle all, the Shuffle toggle, and opening a queue menu.
Preserve exact queue, media, scroll-settling, and prefetch assertions. Profiles run separately from
timings; their nearest-frame and self-only totals are not added together.

For nearby clicks, both Next cases, and Play next, require a median paired
reduction of at least 40% in click-to-frame opportunity at 1,906 Tracks, and
at least 35% in click-to-playing where the action starts audio. At 7,000 Tracks,
require at least 40% in click-to-frame opportunity, except Play next's 30%.
At this scale, nearby clicks and both Next cases must also reduce
click-to-playing by at least 35%. Every primary-action pair must improve.
Profiles must confirm reduced translation, menu, and React work.

For far Up next selections, both Shuffle actions, and opening a queue menu,
a median paired regression must stay within 5% or 15 ms, whichever is larger, in frame opportunity or
click-to-playing. Timing runs report raw `heap_delta_mb` and post-action
`after_heap_mb`. The post-action footprint must not regress by more than
5% or 2 MiB, whichever is larger. Raw deltas are diagnostic: a smaller initial
footprint can free fewer bytes while still finishing smaller, and a zero or
negative delta cannot be a percentage baseline.

Separate memory cohorts collect garbage before the action and after functional
completion. Their post-action `retained_after_mb` must meet the same 5% or 2 MiB
limit. For actions that do not shrink the queue, such as opening a menu,
additional `retained_delta_mb` relative to baseline must stay within 5% of the
baseline's retained post-action footprint or 2 MiB, whichever is larger.
Forced garbage collection stays out of timing runs; memory-cohort timings are
not performance evidence.

A crossed bar requires a reviewed follow-up, not removing inconvenient samples.
CPU steal must remain at or below 1%, and load must stay within the recorded runner limits.

#### Measured behavior

The full comparison uses flat-song queues in headless Chromium at 1280 by 844
pixels on a four-CPU Linux runner. Each table cell gives the baseline and
candidate medians, separated by `/`. These are not median paired reductions.
Frame time is the first frame opportunity after the click, not an exact paint
time. Audio time ends at the browser's `playing` event, not a hardware audio
measurement. Memory is the browser's JavaScript heap in MiB (2^20 bytes),
matching the captured `_mb` fields.
Raw heap delta and final heap are measured without forcing garbage collection.

##### 1,906 Tracks, five pairs per action

| Action | Frame (ms) | Audio (ms) | Raw heap delta (MiB) | Final heap (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Shuffle all | 899.3 / 768.3 | 1,054.1 / 887.6 | 84.7 / 73.0 | 104.2 / 92.7 |
| Next, ready prefetch | 750.4 / 234.6 | 809.3 / 312.8 | 87.9 / 15.8 | 190.2 / 113.1 |
| Next, no ready prefetch | 708.3 / 208.1 | 846.2 / 304.5 | 88.9 / 19.3 | 195.3 / 115.1 |
| Play next | 749.2 / 212.1 | n/a | 82.2 / 19.8 | 188.7 / 110.2 |
| Shuffle toggle | 695.5 / 395.3 | n/a | 44.8 / 1.8 | 144.6 / 101.4 |
| First upcoming song | 764.3 / 241.9 | 820.7 / 330.5 | 86.0 / 15.4 | 191.0 / 117.7 |
| Song at 75% of the queue | 363.8 / 216.5 | 469.3 / 328.0 | 21.5 / 20.2 | 125.9 / 112.2 |
| Open actions menu | 66.2 / 82.6 | n/a | 7.2 / 7.3 | 112.9 / 94.2 |

##### 7,000 Tracks, three pairs per action

| Action | Frame (ms) | Audio (ms) | Raw heap delta (MiB) | Final heap (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Shuffle all | 4,093.9 / 3,349.8 | 4,439.6 / 3,712.2 | 373.8 / 295.4 | 396.3 / 322.8 |
| Next, ready prefetch | 2,742.2 / 1,144.8 | 2,854.6 / 1,260.1 | 333.8 / 151.3 | 740.2 / 469.2 |
| Next, no ready prefetch | 3,119.8 / 1,199.7 | 3,311.3 / 1,515.7 | 338.7 / 156.3 | 747.8 / 472.3 |
| Play next | 3,262.4 / 1,170.0 | n/a | 341.3 / 152.1 | 744.9 / 479.4 |
| Shuffle toggle | 3,449.7 / 2,214.1 | n/a | 218.4 / 132.2 | 626.2 / 446.0 |
| First upcoming song | 2,890.1 / 1,251.9 | 3,021.0 / 1,387.5 | 335.5 / 149.1 | 738.1 / 462.0 |
| Song at 75% of the queue | 1,849.4 / 1,342.0 | 1,997.1 / 1,441.6 | 89.6 / 40.0 | 486.0 / 354.8 |
| Open actions menu | 187.7 / 186.5 | n/a | 2.6 / 2.5 | 405.3 / 328.6 |

All primary-action pairs improve. Median paired audio reductions for the first
upcoming song and both Next cases are 59.9–62.1% at 1,906 Tracks and 54.1–57.6%
at 7,000. Play next's median paired frame reductions are 71.0% and 61.3%.
The runner's maximum CPU steal is 0.019%, and recorded load is 0.8–2.78.
These synthetic local-file results do not predict a provider's network latency.

##### Small-queue menu confirmation

The full comparison's 1,906-Track menu case exceeds the frame regression bar
by 1.7 ms. A preregistered seven-pair confirmation uses the same source and
unchanged probe on another four-CPU runner. Its median paired penalty is
3.4 ms (2.83%), within the bar. Both results are retained; absolute times from
the two hosts are not compared.

| Cohort | Frame (ms) | Paired penalty (ms) | Raw heap delta (MiB) | Final heap (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Full comparison, five pairs | 66.2 / 82.6 | 16.7 | 7.2 / 7.3 | 112.9 / 94.2 |
| Confirmation, seven pairs | 120.3 / 126.8 | 3.4 | 7.3 / 7.4 | 113.9 / 94.2 |

The confirmation has zero CPU steal and load of 1.27–1.65. Individual pairs
range from a 9.4 ms saving to a 71.1 ms penalty; no sample is dropped.
The result satisfies the median-based non-regression gate, not a claim that
menus are faster. Frame scheduling is a possible source of variation, not a
confirmed explanation.

##### Retained memory, five separate pairs per case

These cohorts force garbage collection before the action and after functional
completion. Their timings are excluded from performance claims.

| Case | Before action (MiB) | After action (MiB) | Net delta (MiB) |
| --- | ---: | ---: | ---: |
| 1,906 Tracks, far selection | 93.398 / 72.786 | 41.405 / 30.419 | -51.973 / -42.389 |
| 7,000 Tracks, open menu | 380.652 / 304.666 | 380.625 / 304.641 | -0.049 / -0.024 |
| 7,000 Tracks, first upcoming song | 380.637 / 304.992 | 499.737 / 338.334 | 119.099 / 33.356 |

All retained-footprint and growth gates pass. A far selection frees fewer
bytes in the candidate because it starts smaller; its final footprint remains
lower. These measurements are not a general leak test. Manual screen-reader
checks are not included in this evidence; the
[release-time checks](Accessibility.md#manual-checks) still apply.

#### Remaining limits

Every unfolded row still mounts. Registering or removing sortable rows copies
growing or shrinking maps; each sortable row also derives arrays from the full
sortable order. Those costs can grow quadratically. Shuffle still moves the
complete DOM list, and a far Up next click still removes many rows.

Reusing row content does not remove these costs or promise instant playback
for arbitrarily large queues. Windowing the queue is a separate design: it must
resolve Find, screen-reader navigation, keyboard dragging, and drag overlays
before changing the mounted list.

### Windowed queues

> [!NOTE]
> **Implemented.** Library and Now Playing window long queues by default.
> Automated interaction and production performance checks pass.
> The maintainer has signed off on rollout; that approval is not a
> detailed screen-reader test record.

#### Scope and activation

The first row switches between **Up next** and **History** and holds the
panel action: minimize or expand in the Library, and close in Now Playing.
The expanded **Up next** row shows the queue length next to the sleep timer,
album folding, **Display**, and **More**. At narrow widths, **More** also holds
album folding so the direct controls stay on one row. **Clear Up next** is
always a named menu action, never the close button. The minimized Library
view keeps the timer in **Up next** and shows a single list item.

The complete queue remains the source of truth for playback, shuffle, repeat,
duration, persistence, and move destinations. Only rendered rows are windowed.
An explicit `windowed` input on `QueuePanel`, off by default, selects this
renderer. Library and Now Playing enable it so application
tests, measurements, and human review exercise the same code. No hidden URL
flag, saved preference, schema, or dependency is added.

Small queues with at most fifty display rows render in full without an extra
control. **Display: All** remains selected if the queue shrinks. The
panel owns that choice, so an empty queue does not reset it; closing and
reopening the Now Playing panel does. Unmeasured or hidden large panels use
a bounded initial range until their real dimensions arrive.
Minimizing the Library queue keeps that choice. Expanding restores either
windowing or **Display: All**; the compact view renders only the next song.
Crossing the fifty-row threshold does not remount surviving rows or close their
menus; only an explicit rendering-mode toggle resets row-local state.

The **Display** menu sits beside the queue length, on the same row. The
button shows a strip inside a square for **Partial** and a filled square for
**All**; its accessible name includes the current choice. The menu gives
both options by name, marks the current choice, and explains the difference.
The same help appears on hover and keyboard focus. Selecting an option
returns focus without scrolling the button into view. The choice is local to
the panel and never changes the queue. The control is disabled during a
pointer or keyboard move. Switching modes cancels pending focus work and
closes row menus. Browser Find and screen reader browsing reach only mounted
rows while windowed; **All** makes the complete list available.

#### Rendering and identity

`QueueWindow` uses the existing TanStack element virtualizer against the
panel's scroll container, not the document. Flattened display rows contain
ordinary entries and split-file group headings. Group headings are not
draggable; move positions still count every upcoming entry, including folded
songs. Row identities use entry keys, not Track ids or array positions.

The mounted set contains visible rows, four overscan rows on either side,
first and last rows for native keyboard entry, and rows retained for focus,
an open menu, or a drag. An active drag also retains its current target and
the neighboring entries. A retained song keeps its group heading available.
The list reports display-row positions and total size through ARIA; these
positions are distinct from spoken song move positions.

Typed display-row descriptors are selected before React creates their row
components. Flat primitive window props keep row memoization effective.
Rows use absolute positioning with inline insets, preserving album indentation
without overflowing. Their top is the virtual start minus the measured list
offset inside the scroll panel. Drag transforms remain separate.

Height measurements include vertical margins. Observe the list's offset,
panel width, and text size. When the layout invalidates measured heights,
remeasure the mounted rows after clearing the cache. Before removal, folding,
resizing, or switching rendering modes, preserve the first visible row's key
and offset inside the panel. Restore them after measurement; use the nearest
surviving row or its group heading if it disappears. A panel at its top stays
at the top. A failed anchor case is a regression, not an accepted jump.
When the panel header is sticky, its bottom edge defines the visible top for
rows, including the panel's padding. The measured inset guides virtual and
native focus scrolling and anchor restoration. A static header needs no inset;
unmounting the window restores the panel's original scroll padding.

#### Interaction proof

Keep the current Radix menu and memoized row body. An open menu pins its
trigger row until it closes. A focus request pins its destination before
focusing; Tab must continue to the next logical control rather than jumping
across an unmounted interval. Intentional focus outside the queue cancels a
pending request. Removed entries must not regain focus.
Retained indices are deduplicated and sorted in display order. Intercept Tab
only when crossing from the last control to an unmounted next row, or from
the first control to an unmounted previous row. Do not intercept while dragging.
Post-move focus uses the same pin-before-focus path. Position and set-size
attributes belong on list items, not the list.
If a menu move places a song inside a folded group, focus returns to the
group's fold button rather than a hidden song or the queue tab.

Use dnd-kit's existing vertical strategy and pointer and touch sensors.
The windowed renderer owns keyboard movement by logical entry position, as described
below; other callers keep dnd-kit's keyboard sensor. Keep the complete shown entry
order in `SortableContext`. Retain
the active row and portal a decorative `DragOverlay` to the document body
or the supplied modal container. Dedicated overlay styling must not create
another scroll panel or sortable item. Keep the overlay component mounted,
disable its drop animation, and constrain it to the first scroll ancestor.
The original windowed row stays an absolute-positioned placeholder without
a floating shadow. A drag can scroll beyond the initial mounted range; neither
dropping nor Escape may change the queue more than once.

Pinned rows outside the visible, overscan, and active drag-neighbor ranges
are not drop targets. This prevents a distant first, last, focused, or menu row
from becoming the closest target across an unmounted gap. The active row
remains a target.

Keyboard movement advances through shown entries, including across virtual
boundaries and album headings, independently of measured drop targets.
Retained neighbors keep the logical destination available for presentation.

For a pointer or touch drag, snapshot the active key, title, and queue revision at pickup. Queue mutation
invalidates the gesture: hide the overlay, disable sorting transforms, stop
over-target announcements, cancel the drop, and guard the move command.
Cancellation names the original title. Do not remount `DndContext` or send
synthetic Escape: this dependency detaches sensor listeners only on release
or actual cancellation. An invalid gesture remains inert until that happens.

#### Validation

- [x] A large queue mounts a bounded number of rows, and **Display: All** restores
  every unfolded row without changing playback or queue order.
- [x] Native Tab and Shift+Tab reach each control across virtual boundaries
  and leave the list at its true ends.
- [x] Mouse, touch, and keyboard dragging cross the initial mounted range;
  Escape cancels, focus returns, and move announcements name the true position.
- [x] Open menus remain attached to their trigger; live menu moves, duplicate
  Tracks, folded groups, and removed rows keep their semantics.
- [x] Scrolling and row measurements remain stable at desktop and phone
  widths, in both themes, with larger text and reduced motion.
- [x] Clicking a visible entry invokes the exact key immediately; queue
  rendering remains bounded after Next and a far selection.
- [x] Neon reviews the interaction evidence and identifies any remaining
  default-rollout blockers.
- [ ] Detailed human VoiceOver with Safari and NVDA with Chrome or Edge
  results are recorded.

Use focused unit tests for the retained set and logical control navigation,
then headless, muted browser tests against a disposable synthetic queue.
The harness uses the real queue reducer and shared row components, not a
second implementation of playback ordering. It must never contact the
household server or an outside provider.

The interaction harness establishes feasibility, not a latency percentage or
accessibility conformance claim. Production performance measurements,
human test evidence, and maintainer acceptance are distinct.

#### Reproducing the interaction proof

From `web/`, run:

```bash
npx --no-install playwright test --config playwright.queue-windowing.config.ts
```

This builds `queue-windowing.html` into an isolated output directory and serves
it on loopback port 4498. It runs the real row components and queue reducer
against synthetic data, with headless, muted Chromium. The default application
entry does not include the harness. No audio server is started.

The proof covers bounded rendering with 500 and 7,000 songs, **Display: All**, forward
and backward Tab, native list exit, open-menu pinning, move-to-end focus,
mutation during a drag, and mouse/touch scrolling beyond the initial window.
It also checks preserving an entry's viewport offset through Next, switching
rendering modes, and larger text. These cases pass in the current renderer.

The forty-key reproduction under reduced motion reaches the fortieth
destination and commits once. Reverse inputs, boundary clamping, repeated
pickup keys, immediate drop or cancellation, folded song positions, and
focus return have dedicated checks. A batched-input test sends all directions
and the drop before React renders again, verifying that rendering cannot
lose the destination.

The expanded proof mounts the real Now Playing dialog alongside the background
queue. It checks modal overlay geometry, scoped menus, keyboard cancellation,
and independent fallback choices. Menu ownership includes the panel id, so
focus in one panel cannot retain another panel's menu state. It also covers
anchors across folding and duplicate entries and checks pointer/touch listener
cleanup after a queue mutation and release. Immediate pointer/touch listener
detachment before release remains outside the dependency's supported contract.
Human screen-reader behavior is still unverified.

#### Logical keyboard movement

> [!NOTE]
> **Implemented.** Track keyboard movement by entry identity
> rather than treating the next measured DOM rectangle as the destination.
> Pointer and touch dragging keep the existing dnd-kit path.

A windowed queue handle starts a local keyboard move with Space or Enter.
Windowed queues register only pointer and touch sensors with dnd-kit, so
there is one owner of keyboard movement. Other controls, such as song titles
and menus, never start a keyboard move. Handled keys suppress native button
clicks and scrolling.
Up and Down move one place through the complete shown-entry sequence, skipping
group headings and folded songs. Each received key updates a synchronous
session before any rendering work, including repeated keydown events.
The position is clamped at both ends; opposite inputs reverse immediately.

The session owns a source entry key, a target entry key, and the queue revision
at pickup. React state mirrors its latest target for presentation but is not
the source of truth for the next input. Forty Down presses followed by Space
therefore commit the fortieth destination even when scrolling has not settled.
No queue mutation happens until drop. Space or Enter ends the session and
invokes the existing key-based move command once; dropping at the starting
position is a no-op. Escape cancels, suppresses propagation to an enclosing
dialog, and returns focus to the source handle. Tab or Shift+Tab cancels and
allows normal focus navigation, including mounting an unrendered neighbor,
without pulling focus back. Repeated
Space or Enter events cannot accidentally finish the gesture.

Only the active source, logical target, and their neighbors are additionally
retained. The target scrolls into view within the queue pane after layout;
several inputs may share one visual update without losing their movement.
A destination outline shows the current target. The focused source handle
reports its pressed state, and a local live region announces the source and
its destination using the full queue's song positions, including folded songs.
After drop or Escape, pin and focus the source handle when it still exists
and focus has not moved intentionally elsewhere. Its pressed state is applied
after dnd-kit's attributes. A logical drop uses the raw move command rather
than the menu-move helper, avoiding duplicate announcements and menu focus.
The window skips anchor restoration only when the committed shown-entry
order matches its own drop, so restoring the old scroll position cannot fight
bringing the moved handle into view. The one-shot focus request is released
after it is handed to the window; it does not retain the source forever.

An entry-order change, a fold change, focus leaving the source handle, or pointer
interaction inside the queue cancels the keyboard session. Starting a pointer
drag also cancels it; **Display** is disabled during either kind of drag.
Drop checks the latest committed queue revision again, independently of the
last painted target. The session closes before dispatching a move, so
re-entrant input cannot send a second command. Cancellation uses the source
title captured at pickup, even when that entry has been removed.
Unmounting the window discards it. This adapter installs no sensor-owned
document listeners and does not send synthetic keys or remount `DndContext`.

The full-list mode within the windowed renderer uses the same keyboard path.
Queues not opting into windowing and other sensor callers keep their existing
keyboard sensor.

Pure tests specify rapid, reverse, clamped, canceled, and repeated completion
inputs. Browser tests keep the forty-key reproduction unchanged and
add reversal, boundary, immediate drop/cancel, folded positions, focus, and
queue-mutation cases. Pointer/touch and Tab-navigation proof must stay green.
Neon reviews this design before implementation and the evidence afterward.

#### Rollout gates

> [!IMPORTANT]
> **Rollout accepted by the maintainer.** Automatic interaction and performance
> gates pass. Publication still requires current-revision CI and final review.
> Maintainer acceptance does not establish that manual checks were executed.

Windowing is enabled explicitly in Library and Now Playing.
There is no private build-only switch: browser tests,
measurements, and human review must exercise the same candidate. Small queues
stay fully rendered, and **Display: All** remains available for complete-list browsing.

Run the existing application unit, browser, compatibility, and accessibility
gates on that candidate. Keep the synthetic interaction harness as additional
coverage for large queues, duplicate entries, folded albums, simultaneous
panels, and invalidated gestures. It is not a replacement for real playback.

Paired production measurements use the protocol in
[Acceptance and retention](#acceptance-and-retention), with both builds on the
same quiet runner and profiles separate from timings. Compare against the
current full-list implementation, not the omitted-queue diagnostic control.
Use five pairs per action at 1,906 Tracks and three at 7,000.

| Gate | 1,906 Tracks | 7,000 Tracks |
| --- | --- | --- |
| Frame opportunity, seven queue-changing actions | At least 40% median paired reduction; every pair improves | At least 60%; every pair improves |
| Click-to-playing, actions starting audio | At least 25% median paired reduction | At least 40% |
| Open actions menu | Regression within 5% or 15 ms, whichever is larger | Same |
| Retained post-action heap, separate forced-GC cohort | Existing footprint non-regression rule | At least 40% reduction |

The seven queue-changing actions are Shuffle all, both Next cases, Play next,
the Shuffle toggle, and nearby and far Up next selections. Retain the menu
control and all complete-queue, media, prefetch, and error assertions while
requiring fewer than forty mounted rows in the measured windowed viewport.
Memory growth uses the existing positive-footprint budget; do not divide by
a zero or negative raw heap delta.

Additional large-queue diagnostics sweep top, middle, and far scroll positions,
open a menu at a far position, and capture the time to start an arbitrary
album segment. The segment capture establishes a baseline for a separate
audio-start optimization; it does not authorize playback changes here.
No provider-network or hardware-speaker latency claim follows from these tests.
For segment selection, measure a source switch separately from a seek within
the loaded source. The latter can finish without calling `play()` again.
Use the first post-click media event whose source and segment offset match,
whose ready state permits playback, and which is neither paused nor seeking.
Keep the playback request timing alongside this readiness marker; do not
require a new `playing` event for a same-source seek.

For manual verification, a human records the date, candidate revision, OS, browser,
screen reader, pass/fail results, and defects for both VoiceOver with Safari
and NVDA with Chrome or Edge. Use a queue with more than two hundred songs,
a split-file album, and duplicate Tracks in Library and Now Playing. Check
list and song positions, Tab entry and exit across virtual gaps, logical
reordering, Escape and Tab cancellation, focus return, row menus, **Display: All**
with browse mode and browser Find, and 200% zoom with reduced motion.
The expected limitation of windowed browse mode must be acknowledged.
Follow [Manual checks](Accessibility.md#manual-checks); automated role
assertions and general approval do not substitute for the human record.
An explicit maintainer-directed rollout acceptance is recorded as acceptance,
not as an executed test run.

### Playing-badge rendering

> [!NOTE]
> **Implemented.** Keep the current Track's animated badge while avoiding
> repeated painting of its bars.

The Playing badge is a decoration inside `TrackTable`'s `CoverBadge`.
Three bottom-anchored elements change height through `scaleY`, rather than
repainting three gradient backgrounds.
The badge's size, color, rhythm, label, and place over the cover stay the same.
The current Track keeps its badge when paused, matching the existing behavior.
Changing that behavior, other animations, and first-load work are outside scope.

#### Badge positioning and motion

`CoverBadge` keeps its existing inputs and status precedence. A lookup or
download status replaces the Playing badge; otherwise the current Track has
the localized Playing label and title. Three decorative spans stay inside
the existing `aria-hidden` bars element. No state, animation clock, public API,
or dependency is added.

The `bars` element keeps its inline size and becomes the positioning reference.
Each child is 22% wide and fills its height before transformation. Horizontal
positions are 0%, 39%, and 78%, matching the gradient alignment. Each child
scales from the bottom and uses its own `@keyframes` rule:

| Cycle position | Left bar | Middle bar | Right bar |
| --- | ---: | ---: | ---: |
| Start | 60% | 100% | 40% |
| Halfway | 100% | 35% | 80% |
| End | 40% | 75% | 100% |

Motion takes 1.1 seconds, with `ease-in-out` between the listed cycle positions, repeating
forever in alternating directions. Reduced motion disables all three
animations and keeps the starting heights. Resizing and theme changes use
the same relative sizes and accent color; no permanent `will-change` hint
is added.

```mermaid
flowchart LR
  T["Current Track and status"] --> B["CoverBadge"]
  B --> L["Localized label and title"]
  B --> D["Hidden decoration"]
  D --> C["Three bottom-anchored scaleY bars"]
  R["Reduced motion"] --> S["Static starting heights"]
```

#### Badge acceptance

- [x] Preserve the badge's bounding box, color, horizontal alignment, and
      animation heights across the complete forward and reverse cycle.
- [x] Animate transforms, not layout or background properties; keep the
      original duration, easing, direction, and reduced-motion appearance.
- [x] Preserve current-track changes, paused-track behavior, status
      precedence, localized labels, and accessible hiding of the decoration.
- [x] Compare phase-matched pixels at desktop and phone widths in light
      and dark themes, including reduced motion.
- [x] Compare separate compiled baseline and candidate builds in seven
      alternating headless pairs per playback state. Keep the badge moving;
      record actual audio progress, renderer work, and `keydown` timing.
- [x] Obtain independent implementation review and reconcile the measured
      result here without claiming physical display latency, whole-machine
      CPU usage, or a first-load improvement.

Existing Track-table unit tests own status precedence and current-track
selection. Browser tests check CSS motion, geometry, and reduced motion.
Timing measurements stay outside CI.

#### Badge measurements

Separate production builds were compared in headless Chrome with a
1,906-Track Library, one visible Playing badge, and two queued Tracks.
Seven alternating pairs per playback state ran on a busy shared Mac.
Audio advanced in every playing sample and stayed paused in every paused
sample; the badge continued animating in both states.

| Playback state | Baseline renderer work | Transform renderer work | Median paired reduction |
| --- | ---: | ---: | ---: |
| Playing | 595 ms/s | 303 ms/s | 47.5% |
| Paused | 279 ms/s | 7.5 ms/s | 97.4% |

The work columns are medians of Chrome's renderer-task duration per second.
The reduction column is the median of each pair's percentage reduction,
not a ratio of those medians. All playing pairs improved by 44–56%; all
paused pairs improved by 96–98%. In separate three-second playing traces,
main-thread Paint events fell from 297 to 6 while Layout events stayed at 3.

Keyboard-to-next-paint medians were 120 → 104 ms while playing and
96 → 104 ms while paused. These mixed results do not establish an input-latency
improvement. The measurements describe this browser workload, not physical
display latency, whole-machine CPU use, field responsiveness, or first load.

Phase-matched captures cover the forward and reverse cycle and reduced motion,
at desktop and phone widths in both themes. The outer box and colors match;
bar geometry differs by at most 0.016 CSS pixels. The crops are not
pixel-identical: transformed elements rasterize fractional edges differently
from gradients. Differing pixels stay within 1.1 CSS pixels of bar boundaries
at a device scale of 1.

### Seek-thumb rendering

> [!NOTE]
> **Implemented.** Keep the seek thumb's motion and interactions while
> avoiding a layout-dependent transition in browsers that support the clipping rules.

The fill and thumb move through transforms for 260 ms after each playback
update. The thumb's motion continues while it is transparent, so avoiding
layout work matters even when nobody is pointing at the bar.

#### Positioning boundary

`SeekBar`'s JavaScript state and event handling are unchanged. A decorative
`seek-thumb-clip` span fills the seek bar and contains a full-width,
zero-height `seek-thumb-position` span around the existing fixed-size thumb.
The positioning box translates by
`calc(var(--played) * 100%)`; its own width is the seek bar's width.
The circle retains its color, shadow, size, horizontal centering margin,
opacity, and accessible hiding.

```mermaid
flowchart LR
  P["Position / duration"] --> V["--played"]
  V --> F["Fill: scaleX"]
  V --> T["Full-width positioner: translateX"]
  T --> C["Fixed-size thumb"]
  W["Seek bar width"] --> F
  W --> T
```

The positioning box is at the bar's vertical center; the circle is at its origin.
The stationary clipping span uses `overflow: clip` and a `3rem` clip margin
to bound scrollable overflow while leaving room for the circle and its shadow.
Only the decorative thumb is inside it; tooltips and previews remain outside.
Percentages preserve alignment when the bar resizes, without JavaScript
width measurement or containment on the interactive slider.
Browser geometry checks cover 0%, 50%, and 100% at desktop and phone widths,
including the first frame after resizing. Scroll extents match each layout's
existing extent throughout that range; this does not repair pre-existing
overflow in Now Playing.

The positioning box has a 260 ms linear `transform` transition; the circle
keeps its 120 ms opacity transition. Movement is immediate while held and
when reduced motion is requested, matching the fill. No permanent
`will-change` hint is needed.
An `@supports` guard enables this path only when `overflow: clip` and
`overflow-clip-margin: 3rem` are supported. Otherwise, both wrappers use
`display: contents` and the circle keeps its `left` transition. No performance
gain is claimed for that fallback.

The slider, pointer capture, keyboard seeking, sent-position hold, segmented
fills, tooltips, previews, playback state, and server protocol remain unchanged.
The playing bars, note/record animation, Artists rendering, and startup are
outside this component.

#### Seek-rendering evidence

A disposable Library contains 1,906 tracks, 890 album cards, and two queued
entries, with real local silent audio. Headless Chrome at 1280 by 800 compares
the compiled baseline and candidate while Albums is open and playback
continues. Seven pairs alternate build order for each condition: the thumb
hidden, and the thumb visible under the pointer. No household data or outside
site is used.

Each sample measures renderer task, scripting, and layout duration over about
three seconds, divided by recorded elapsed time. Three Enter presses on
**Volume down** then check both actual audio volume and its displayed value.
Event Timing measures each `keydown` to its next browser paint; each sample
contributes the median of its three interactions.

| Thumb | Measure | Baseline median | Candidate median | Median paired saving |
| --- | --- | ---: | ---: | ---: |
| Hidden | Renderer task time per second | 494 ms | 178 ms | 329 ms (64.2%) |
| Visible | Renderer task time per second | 526 ms | 170 ms | 355 ms (67.5%) |
| Hidden | Layout time per second | 8.78 ms | 0.37 ms | 8.49 ms (96.4%) |
| Visible | Layout time per second | 9.14 ms | 0.29 ms | 8.85 ms (96.7%) |
| Hidden | Keydown to next paint | 48 ms | 48 ms | 8 ms (12.5%) |
| Visible | Keydown to next paint | 64 ms | 48 ms | 16 ms (28.6%) |

The before/after columns are medians across samples; paired savings and
percentages are medians of each pair's differences. Task and layout time
improve in every pair. Scripting stays similar: hidden-thumb medians are
66.8 and 67.6 ms per second; visible-thumb medians are 63.7 and 62.4 ms.
Next-paint results are less consistent. Hidden-thumb timing improves in four
pairs, ties in two, and is 8 ms slower in one; visible-thumb timing improves
in six and is 16 ms slower in one. This supports retaining the renderer
saving, not a universal latency improvement.

All final samples retain moving audio and a moving thumb. The measured windows
last 3.002–3.066 seconds and contain 11–12 progress events in either build.
Audio readings around those windows advance 3.051–3.192 seconds. All key events
have an Event Timing entry; none is replaced with zero or an assumed
below-threshold value. The final collection has no failed or replaced trials.
Earlier incomplete diagnostic collections are not part of these results.

Separate three-second traces with the thumb visible show 177 layout events
and 352 paint events in the baseline, versus 3 and 6 in the candidate.
These traces support the rendering explanation; they are not additional
paired samples or proof of a particular GPU compositing path.

The measurements run on a **busy, shared Mac**, without artificial CPU
throttling; the one-minute load average ranges from 16.9 to 28.6.
Headless paint timing is a laboratory measurement, not physical display
latency, a whole keyboard interaction, or field INP. Renderer task time is
not whole-machine CPU usage. No first-load improvement is claimed.

#### Acceptance

- [x] Add browser regression coverage that distinguishes transform-based
      movement from the baseline `left` transition.
- [x] Match thumb center to bar position at the endpoints and intermediate
      values, including narrow widths and the first frame after resizing,
      both during a transition and after it settles.
- [x] Preserve the 260 ms linear interpolation and alignment with the fill;
      held and reduced-motion updates must be immediate.
- [x] Preserve clicks, drags, pointer cancellation, keyboard seeking, unknown
      duration, and the sent-position hold until the player responds.
- [x] Check segmented album bars and both the regular and Now Playing layouts.
- [x] Keep endpoint hit targets, hover/focus visibility, shadow,
      tooltip/preview layering, language, and slider accessibility without
      adding horizontal scrolling to the document or modal container.
      Paired light/dark image crops preserve the shadow and endpoints;
      desktop modal edges differ by less than a pixel in rasterization.
- [x] Compare scroll extents through the full range against the layout's
      existing extent, including a modal with pre-existing overflow.
      Verify the clipping-disabled fallback and shadow/endpoint hit areas.
- [x] Compare real baseline and candidate in seven alternating headless
      pairs during playback, with the thumb hidden and visible, and record
      renderer task/layout time, actual audio progress, and time from `keydown`
      to next paint.
- [x] Verify that movement remains active; do not claim a saving from hiding
      or stopping the indicator. Inspect compositing or rendering traces.
- [x] Obtain independent implementation and retention review, then reconcile
      this record with the actual result. No timing thresholds enter unit CI.

The existing seek-bar unit and browser suites own interaction semantics.
Use browser geometry and animation checks for the new positioning boundary.
No dependency, animation clock, or public API is added.

### Queue rendering during playback

> [!NOTE]
> **Implemented.** Keep the queue header current without
> rendering every unchanged queued item on each progress update.

`QueuePanel` reads elapsed playback time to show when the queue ends.
Its `QueueContents` child reuses unchanged draggable contents through
React's `memo`. Sortable state, kind marks, translated labels, and controls
do not need rebuilding just because the audio clock advances.

#### Queue-rendering evidence

A disposable catalog contains 1,906 tracks backed by local silent WAV files.
Only the local-file plugin is enabled; no outside site or household data
is used. Foreground Chrome at 1280 by 800 compares the complete baseline
and candidate with Library and Up next visible during playback. Seven
pairs alternate which build runs first for each queue size.

Scripting is measured over three-second windows, divided by the recorded
elapsed time; actual windows range from 3.001 to 3.034 seconds. Each sample
then measures three Enter presses on **Volume down**, checking the audio
volume and displayed value. The browser's Event Timing measures each
`keydown` through its next paint. Each sample contributes the median of its
three interactions.

| Queue | Measure | Baseline median | Candidate median | Median paired saving |
| --- | --- | ---: | ---: | ---: |
| 1,905 entries | Scripting per elapsed second | 963 ms | 149 ms | 815 ms (84.6%) |
| 1,905 entries | Keydown to next paint | 1,112 ms | 168 ms | 952 ms (87.6%) |
| 2 entries | Scripting per elapsed second | 139 ms | 127 ms | 7 ms (5.6%) |
| 2 entries | Keydown to next paint | 88 ms | 80 ms | 8 ms later |

The before/after columns are medians across samples; paired savings and
percentages are medians of the differences within each pair. Both
long-queue measures improve in every pair. All expected rows remain in the
DOM, audio continues, and each input occurs in a focused, visible page.
Each long-queue window delivers 2–6 progress events with the baseline and
10–11 with the candidate. The saving does not come from delivering fewer
updates.

These are measurements on a **busy, shared Mac**, without artificial CPU
throttling. Its one-minute load average ranges from 10.9 to 71.0 during
the long-queue pairs. Absolute times are not a quiet-machine estimate,
a first-load improvement, or field INP. Scripting time is a renderer
measurement, not whole-machine CPU utilization.

Short-queue latency is inconclusive: four pairs are slower, two tie, and
one improves. The largest paired delay is 56 ms. A secondary DOM-change
and following-frame proxy stays near 49 ms; it is not a paint timestamp.
Do not claim a short-queue latency improvement or proof of no regression.
The repeatable long-queue gain supports retaining the change.

#### Queue-rendering boundary

The clock-dependent header is separate from queue contents wrapped in
`memo`. Every expanded row stays in the DOM;
folded groups retain their current behavior. This component does not
virtualize or truncate the list.

```mermaid
flowchart LR
  P["Elapsed time, duration, clock"] --> H["Queue header"]
  Q["Queue, tracks, folds"] --> C["Queue contents"]
  A["Current queue commands"] --> C
  L["Language"] --> H
  L --> C
  D["Drag state"] --> C
```

| Part | Responsibility |
| --- | --- |
| `QueuePanel` | Tabs, sleep timer, clear and fold-all controls, duration and ending-time display. |
| `QueueContents` | Sortable context, rows, group controls, and drag announcements. |
| Local and remote player hooks | Queue command callbacks whose identities stay stable across elapsed-time updates, with current behavior when their real dependencies change. |

Queue-derived arrays are reused while their queue, track map, and folded-file
set are unchanged. The cache uses the queue snapshot, not just its entries array:
advancing the current entry changes Up next even when entries are reused.
The contents receive only the data and commands they need, not the whole
changing `Player` object. The header responds to elapsed time, duration,
repeat mode, playback state, the clock, and formatting locale. An unknown
duration remains unknown; no cached total may invent an ending time.
The total duration itself is cached, so clock updates do not rescan every
queued entry.

The required commands, `playAt`, `move`, and `remove`, pass through as stable
references without fresh wrappers. Local seeking reads the current audio
and segment refs; `playAt` depends on the current entry key and seek callback.
Remote commands keep their delivery order and error reporting, and new
commands bind to the current sign-out callback. Ordinary callback
dependencies keep these bindings current; there is no comparator that
ignores functions or mutable callback cache.

The contents update for queue edits, changed track metadata,
folding, language changes, drag state, and a changed announcement
container. The contents read language themselves, so `memo` cannot freeze
translated controls or drag messages. The regular panel and the Now Playing
panel keep separate folded state. Modal announcements belong inside the
dialog, not necessarily inside its queue section.

New remote reports may replace the queue object. That invalidates the
cache; there is no deep comparison or remote protocol change. Not every
remote report becomes cheap.

#### Queue-rendering acceptance

- [x] Command identities remain stable across elapsed-time-only updates,
      preserving seeking, moving, removing, and command order.
- [x] Commands use the current entry, queue, audio
      segment, authentication callback, and selected local or remote player.
- [x] Queue a remote command behind a pending one, change the sign-out
      callback, then send another command. A rejection must not stop later
      delivery, and a new 401 must use the new callback binding.
- [x] Preserve queue changes, duplicates, missing tracks, unknown durations,
      grouping, folding, and the existing row/control click behavior.
- [x] Keep duration, ending time, sleep timer, and playback controls live.
- [x] Exercise pointer and keyboard dragging during playback, including
      removal, queue changes, and resizing, in regular and Now Playing panels.
- [x] Drop an entry past a folded album using the keyboard. Its destination
      and translated announcement must use the full Up next order, not
      just the visible rows.
- [x] Verify metadata, lyrics availability, and English/Simplified Chinese
      changes reach the list and announcements while playback continues.
- [x] Compare actual baseline and candidate with the same short and long
      queues, real silent playback, and recorded sample durations/events.
      Confirm all expected entries remain present.
- [x] Measure foreground interaction-to-next-paint as well as scripting.
      Keep timing comparisons out of required unit-test thresholds.
- [x] Obtain independent implementation review and retain the change only
      when the candidate demonstrates repeatable benefit.

Hook and component tests check command and data correctness. Browser tests
cover dragging, folding, resizing, removal, and a live language change in
the mounted modal. Local benchmarks measure rendering cost without counting
private render calls.

Queue virtualization, initial queue-mount cost, gallery rendering changes,
backend changes, and new dependencies are outside this component.

## What the API shows

| Route | Who | Does |
| --- | --- | --- |
| `POST /api/tracks/{id}/playback` | Signed in | Picks a Source; answers ready, preparing, or unplayable |
| `GET`, `HEAD /api/sources/{id}/audio` | Signed in | Serves a Source's audio, with Range; 404 when it can't play, 409 when it must be prepared first |
| `PUT /api/plays/{id}` | Signed in | Records a play of a Track under a client UUID |
| `GET /api/plays?limit=` | Signed in | The Account's History: up to `limit` (at most 500) of its plays, newest first |
| `DELETE /api/plays` | Signed in | Clears the Account's History |
| `PUT /api/plays/{id}/listened` | Signed in | Notes how long a recorded play was listened to; the longest time stays |
| `GET /api/plays/counts?days=` | Signed in | How often and how long the Account played each Track in the last 7 or 30 days, cleared plays included, or all time with no `days` |
| `GET /api/tracks` | Signed in | Each Track now also has its `availability` |

## Testing

- **Range:** unit tests and a Hypothesis property: for any slice and any
  satisfiable range, the body is exactly those bytes of the slice. httpx tests
  for `bytes=0-1`, open-ended, suffix, unsatisfiable (416), several ranges,
  malformed headers, `HEAD`, `ETag` with `If-Range` and `If-None-Match`, and the
  media types, including a stored zip member's.
- **Locations:** a fake plugin whose location is outside the Library, past the
  file's end, a link, or not a regular file is refused; a missing file answers
  404; a file changed after it was located is located again.
- **Preparing:** a compressed member prepares through a real Job process, then
  plays from the cache; two requests at once start one Job; a Source with a
  ready Source and a compressed one plays the ready one.
- **Plays:** recording twice counts once; the same id with another Track is
  refused; another Account's ids are its own. History lists plays newest
  first; clearing hides them and still counts a play sent again once; a play is
  forgotten only past 30 days and the newest 500. Play counts over 7 or 30 days
  are the Account's own, keep cleared plays, and fit in the 30 days plays are
  kept.
- **Client:** Vitest for the queue reducer, the play-count rule, and the
  components; Playwright against the real server, with a Library of generated
  WAV files, for signing in, playing, seeking, and moving through the queue. A
  test of the built package checks it holds the client.
- **By hand on iOS:** the lock screen, background playback, and moving to the
  next Track while locked.

## Left for later steps

- **Bilibili Downloads** play through the same `playback` request, and play
  whatever their Source's state; see [Bilibili](Bilibili.md#playing-a-download).
- **The storage limit** and removing cache copies, in step 6.
- **The full views** are in [Web client](Web%20client.md); artwork and SSE
  progress, in step 7.
