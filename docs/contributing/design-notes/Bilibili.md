# Bilibili

> [!NOTE]
> **Status: standalone parts and joined albums are implemented with yt-dlp.**
> The yutto fallback is not implemented.
> This note describes how medleyplay adds music from
> Bilibili: linking an Account's login, turning a link into Tracks, downloading
> their audio, playing the Downloads, and reporting progress to every browser.
> What adding must do is in [MVP](MVP.md#add-from-bilibili); how the plugin is
> built is in [Architecture](Architecture.md#the-bilibili-plugin).

## Contents

- [Where this stands](#where-this-stands)
- [Extension points](#extension-points)
- [Linked accounts](#linked-accounts)
- [A proxy](#a-proxy)
- [Links](#links)
- [Adding from a link](#adding-from-a-link)
  - [One album file](#one-album-file)
- [Downloads](#downloads)
  - [Selecting a downloader](#selecting-a-downloader)
  - [Publishing a Download](#publishing-a-download)
- [Playing a Download](#playing-a-download)
- [Video details](#video-details)
- [Progress over SSE](#progress-over-sse)
- [The bilibili plugin](#the-bilibili-plugin)
- [The yutto fallback](#the-yutto-fallback)
- [What the API shows](#what-the-api-shows)
- [Testing](#testing)
- [Left for later steps](#left-for-later-steps)

## Where this stands

yt-dlp can't read any Bilibili video today: its extractor fails with *Unable to
extract initial state* on every video tried, in the latest release and the
nightly build, and the fix is still under review upstream. yutto signs in but
can't read the sample video either. So step 5 is built in two parts:

- **Step 5a** builds everything up to the tools: the extension points, linked
  accounts, links, adding, Downloads, playing them, SSE progress, and the yt-dlp
  backend, written against yt-dlp's Bilibili extractor and tested against a
  fixture made from its source.
- **Step 5b**, once yt-dlp is fixed, raises the pinned version, records a real
  video's info as the fixture in place of the made one, checks a real download
  by hand, and adds the yutto fallback.

A check on 2026-10-27, through each tool's normal download command, found the
site now refusing both before either reads anything: yt-dlp 2026.10.26 and its
nightly get *HTTP 412 Precondition Failed* for the video page, and yutto 2.3.1
signs in but gets an HTTP error for the video's details. A 412 is Bilibili's
answer to a client it suspects; nothing here tries to get past a refusal, and
none is answered by changing how medleyplay connects.

In November 2026 the household downloaded its videos with yt-dlp's own command,
through a proxy of its own in China. medleyplay can use the same path: an admin
may set the household's proxy, which the plugin hands to the tool as its
standard option; see [A proxy](#a-proxy). The proxy is part of how the household
connects, set by a person, never chosen in answer to a refusal. The live check
of 5b is the household's, through the app. One video's answer, recorded that
way, is a test fixture: the plugin's readers of the video's title, uploader,
length, qualities, and cover agree with it, while the options it passes to
yt-dlp and the errors it sorts still follow yt-dlp's source.

This overrides the MVP's step 0, which had the Bilibili steps wait for the fix:
everything but the tools can be built and tested without Bilibili. Until 5b,
the plugin is **off by default**, since every lookup would fail; turning it on
with `[plugins.bilibili] enabled = true` shows the failure as it is. 5b ends with
a check that the recorded fixture and the made one agree, or the made one goes.

## Extension points

Each is keyed by Source kind, `bilibili`.

| Point | Operation | Runs in | Deadline | Does |
| --- | --- | --- | --- | --- |
| `SOURCE_RESOLVER` | `canonicalize` | Host | 5 s | Turns a link into a video id and an optional part, following a short link |
| | `read` | Host | 10 s | Reads a video's title, uploader, parts, and audio qualities, without a login |
| `SOURCE_DOWNLOADER` | `download` | Job | 2 h | Downloads one part's audio into the Job's working folder, with a login if given |
| `CREDENTIAL_SPEC` | `check` | Host | 5 s | Reads a pasted cookies file and keeps only the cookies the site needs, with their expiry |

- **The core owns the link allowlist,** not the plugin: see [Links](#links).
- **Locators are checked by the plugin API:** a video id is letters, digits,
  `_`, and `-`, and a part is a number from 1, so a plugin can't hand the core a
  path or a URL as a key.
- **An ordinary *no* is a reply, not a failure,** as a Library's missing file
  is: `canonicalize` answers *not a video* for a link to a channel or a live
  room, `read` answers *gone* or *needs a login* for a removed or members-only
  video, and `download` answers *gone*. Only a plugin that breaks counts toward
  its circuit breaker.
- **Qualities are Bilibili's own audio ids,** so either backend fills them:
  `30216` (64 kbps), `30232` (132 kbps), and `30280` (192 kbps), all AAC. Dolby
  (`30250`, E-AC-3) and Hi-Res (`30251`, FLAC) are left out of the MVP, since
  not every household browser plays them. *Best* means the best of those three
  that the login allows.
- **`read` has no login.** A members-only video can still be added by entering
  the parts by hand. Interactive lookup Jobs run one at a time, with the site's
  proxy supplied at execution. They do not occupy the server's plugin host.
- **`download` reports progress** as bytes arrive, through the plugin API's
  `report_progress`, which inside a Job becomes the Job's progress, so the idle
  timeout catches a stalled download. It returns the file's name in the folder,
  the quality it got, and which backend made it.
- **`check` makes no network call.** It parses the file and returns only the
  cookies the plugin names, for its own domains, with the session cookie's
  expiry. Whether the login still works is learned from real Jobs.

## Linked accounts

A *linked account* is an Account's login on a site: for Bilibili, its cookies.

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Core
  participant H as Plugin host
  participant K as Keychain
  B->>C: PUT /api/me/linked-accounts/bilibili (cookies file)
  C->>H: check
  H-->>C: the kept cookies, and their expiry
  C->>K: save under medleyplay / <account id>:bilibili
  C-->>B: valid, expires 2027-04-20
```

- **Pasting:** the body is at most 64 KB, since exporters write every site's
  cookies. The core sends it to `check` and keeps only what comes back; the
  pasted text is never stored or logged.
- **The login is kept in the macOS Keychain** through `keyring`, under the
  service `medleyplay` and the name `<account id>:<site>`. The database keeps
  only its state, expiry, revision, and when it was saved, in `linked_account`.
  The Keychain is written first and the row second, so a crash between them
  leaves a secret with no row, which the next save replaces.
- **Keychain calls are bounded:** macOS can prompt for access or be locked, so
  each call runs in a thread of its own, and its caller, a request or the Job
  runner, waits at most 5 seconds. A call that fails or times out fails what
  asked, with a message saying the Keychain didn't answer: a 503, or a Job that
  waits a minute without starting, as after a network failure.
- **States:** *valid*, and *needs sign-in* after a Job's `AuthError`, once the
  expiry passes, or when the Keychain no longer holds it. Saving a login again
  makes it valid and raises its revision.
- **Reaching a Job:** a Job kind that needs a login names its site, and its Job
  names whose login to use. The runner copies that login, if it is valid, as it
  starts the Job, and remembers the revision it copied. It writes the login
  into `login.txt` in the Job's working folder, readable by its owner alone, and
  passes the path to the program. The working folder is removed after the Job,
  and at startup. So a login lives in the data folder only for a Job's length.
- **Only the Account that asked lends its login.** A Job whose Account was
  deleted runs without one, since a new Account may take the deleted one's id.
  Retrying a Job uses the login of the Account that retries, if it is valid
  when the Job starts.
- **A Job's copy is read-only and thrown away.** yt-dlp doesn't refresh a
  Bilibili session, so nothing comes back: an expired session is pasted again.
- **An `AuthError` marks the login *needs sign-in*** only when the plugin says
  the login was refused, not on an anti-bot refusal, and only when the login's
  revision is still the Job's, so a late failure can't mark a login pasted since.
  A Job without a login fails with *this video needs a Bilibili login*.
- **Removing** a linked account deletes the Keychain item and the row; a Job
  already running keeps its copy until it ends. Deleting an Account removes its
  logins on every site a plugin reads logins for, as well as those the catalog
  knows of.
- **The login never leaves the core:** no route returns it, nothing logs it, and
  a Job's failure or progress message, or a plugin's fault reason, that holds a
  cookie's value, as written or URL-decoded, has it replaced before it is stored.
- **Plain HTTP:** the pasted file crosses the LAN in the clear, as the session
  cookie does; see [Architecture](Architecture.md#deliberately-left-out).

## A proxy

The household may reach Bilibili through a proxy of its own, as it does with
yt-dlp's command. medleyplay hands that one proxy to the tool, as the tool's
standard `proxy` option, and does nothing more.

- **One setting, for admins:** *Settings → Bilibili → Proxy* takes one URL:
  `http`, `https`, or `socks5h`, a host, a port, and optionally a user and
  password, at most 512 characters, with no path, query, or fragment. `socks5`
  and `socks4` are refused, saying to use `socks5h`, since they look names up
  outside the proxy. The URL is checked and rebuilt from its parts; nothing is
  fetched to try it, so saving can't probe a host or contact the site. A host on
  the LAN, or `127.0.0.1` for a tunnel, is allowed: what the proxy fetches is
  always a URL the plugin built, for a host in the allowlist.
- **Kept in the Keychain** under `proxy:bilibili`, since it may hold a password.
  The database keeps its scheme, host, port, and whether it has a login, which
  is all the API shows back. The core keeps the URL in memory once read, so a
  call never waits on the Keychain while it holds the plugin host; a Keychain
  that doesn't answer fails the call as a login does, and so does one that no
  longer holds a proxy the catalog has: a call never goes direct instead.
- **Used for every request of calls keyed `bilibili`:** `canonicalize`, `read`,
  and `download`, so yt-dlp's page, API, and media requests, and the short-link
  hops. `check` makes no network call. The Jobs that find a Track's details get
  it too, for the page and the cover; see [Video details](#video-details). No
  other call gets it: not a Library's, the tags', or the Mode's connectivity
  check, which stays direct.
- **Never from the environment:** with no proxy set, the plugin passes none and
  reads no `HTTPS_PROXY`, system setting, or bypass list; with one set, it is used
  for every host, with no bypass. yt-dlp's own urllib handler, the one it uses
  unless the optional `requests` package is installed, still asks the standard
  library whether to skip the proxy for a host, and the standard library answers
  from `no_proxy` and the system's bypass list, so the plugin gives yt-dlp a
  handler of its own that takes the proxy as given. It supports `http` and
  `socks5h`; an `https` proxy goes through yt-dlp's `requests` handler, which
  ignores the environment's proxies too. medleyplay depends on `requests` and
  `urllib3` for that handler alone, not on `yt-dlp[default]`, whose extras
  include the GPL-licensed `mutagen`. The short-link
  hops use the same handler, set to answer a redirect instead of following it.
- **Reaching the plugin:** the proxy is a field of the `canonicalize` and `read`
  requests, and of a download Job's start, so the plugin keeps none and nothing
  is written to disk. A running Job keeps the proxy it started with.
- **It changes nothing else:** a refusal through the proxy, such as a 412, is a
  refusal as before, with the same message and circuit breaker; nothing retries
  without the proxy, through another, or by other means, and there is one proxy,
  not a list. Saving or removing it resets no fault, retries no Job, and clears
  no Source's state; an admin does those as before. No message suggests a proxy.
  A proxy that is down or refuses its login is a network failure, so a Job
  waits, as after any network failure. Changing it forgets the ten minutes of
  looked-up videos.
- **Kept out of messages,** as a login is: a failure or progress message, a
  plugin's fault reason, or a refused request's error that holds the proxy's
  password or its `user:password@` part, as written or URL-decoded, has it
  replaced before it is stored or answered. A host call's fault is redacted in
  the core too, not only a Job's.
- **What the proxy sees:** the hosts the plugin asks for, and the login's cookies
  only inside TLS. An `http` proxy's own password crosses to it in the clear, and
  the URL crosses the LAN in the clear when it is saved, as a pasted login does.
  Every Account's Downloads use the admin's proxy.

## Links

- **The core recognizes a link** before any plugin sees it. It must be `http` or
  `https`, with no user, password, or port, at most 2 KB long, and its host must
  be in the allowlist, which maps each host to a Source kind:

  | Host | Kind |
  | --- | --- |
  | `bilibili.com`, `www.bilibili.com`, `m.bilibili.com` | `bilibili` |
  | `b23.tv` | `bilibili` |

  Anything else is refused with 422.
- **The plugin canonicalizes it:** `av` ids become `BV` ids, `?p=` becomes a part
  number, and a `b23.tv` short link is followed. The plugin rebuilds the first
  request as `https://b23.tv/<code>` from a code of letters and digits, never
  fetching the pasted text, and follows one redirect at a time, at most three,
  checking each hop against its own copy of the allowlist before fetching it,
  with no cookies and no body read, through the household's proxy if one is
  set. Each hop waits at most a second, so the three stay inside the call's
  5-second deadline. The plugin returns the link it ended on, and the core
  checks that link with its full rules again.
- **yt-dlp is handed a URL the plugin builds** from the `BV` id and the part,
  with only Bilibili's extractors allowed, so its generic extractor never runs.
- **A standalone Source's locator is `<BV id>/p<part>`,** such as
  `BV1Xx41117Tz/p1`. Every link to that part, short or long, `av` or `BV`, names
  the same Source. Joined albums use a separate locator.

## Adding from a link

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Core
  participant J as Lookup Job
  B->>C: Submit a code or link
  C-->>B: Lookup id
  C->>J: Public video or short link
  J->>J: Canonicalize, then read
  J-->>C: Save video metadata
  B->>C: Open the saved result
  C-->>B: Parts, existing Tracks, qualities
  B->>C: Confirm the chosen parts and quality
  C->>C: Queue each new file, separate or joined
  C-->>B: the Tracks, and their Jobs
```

- **Looking up** answers the video's details, each part's Track if it is
  already in the catalog, and the qualities. An invalid input is refused before
  submission; a short link that does not identify a video fails its Job. It takes a bare `BV` or
  `av` code as well as a link. A video that can't be read, because it is gone,
  needs a login, or the read failed, answers `readable: false` with why instead,
  and can still be added; see [Manual downloads](Manual%20downloads.md).
- **Parts to download** lists the parts by title and shows their lengths when
  known. **Select all** includes every eligible part. In **Separate files**,
  only new parts can be selected. Each selected part gets its own file and
  Download Job; the runner limits concurrent transfers. Single uploads stay
  whole even when they have chapters and *Split albums* is set to *Auto*.
- **Group these separate files in one album** gives the selected files a shared album
  title and optional album artist. Track numbers follow video order. These
  are separate files, not [segments of one file](Segments.md). If a selected
  part was added after the list opened, the grouped import refuses the
  selection rather than moving or renaming an existing song. The app opens
  the album page after adding the grouped songs. When adding a single joined
  file, it highlights that file in the Library instead.
- **Download and album grouping** use a readable saved selection. Catalog
  entries, Download Jobs, and removal of the Account's lookup commit together.
  A refusal leaves the lookup available. Jobs run after commit and retry under
  the normal download policy; a failed transfer does not undo the album.
- **Edit titles and artists** suggests the part's title for a video
  with several parts, otherwise the video's, with bracketed tags such as
  `【MV】` at either end removed. The uploader is an editable artist suggestion.
  Checking or unchecking a part keeps its edits. Nothing is added until the
  household confirms.
- **Adding** checks each part and the quality against the saved metadata, not
  details supplied by the client. Confirming a lookup never reads the site
  again. A title is 1 to 512 characters, and an artist at most 512. A video that
  couldn't be read has no details to check against, so its parts are added on
  the household's own details, at the quality `best`.
- **In the manual picker each part is one transaction:** it creates a Track and a Source, or finds
  the existing Source by its natural key and keeps its Track. Two adds racing for
  one part meet at the Source's unique key; the loser rolls back and reads the
  winner's Track, so no Track is left without a Source.
- **Every part without a Download gets a Download Job,** with the adding
  Account's login when it has a valid one. A part already being downloaded keeps
  its Job, even one without a login. So adding twice adds nothing new, and
  returns the same Tracks and Jobs.
- **A part already in the catalog keeps its quality,** and an *unavailable* one
  starts no Job: adding returns it as it is. Choosing another quality is step 7.
- **Offline** refuses a new lookup or confirmation without discarding an
  existing result. A queued Job waits for Online.

### One album file

**One album file** creates one album Track and no song Tracks. Selecting parts
4 and 2 produces audio from part 2 followed by part 4. Already-added parts can
be selected without changing their Tracks or reusing their files. Switching
layouts preserves the selections for parts eligible in both.

- A joined Source names the video and sorted selection, for example
  `BV1Xx41117Tz/joined/2,4`. The numbers identify positions, not immutable
  media. The album links to the whole video and does not accept a manual
  replacement.
- Confirmation validates the saved lookup and queues the album in one
  transaction. Repeating the selection keeps the existing Track, credits,
  quality, and active Job. Repeating a failed download requires an explicit
  retry; a stale retry cannot replace a completed Download.
- A single selected part uses the normal transfer and preserves its bytes.
  For several parts, the source quality controls the transfer. The Job
  downloads each part with yt-dlp's native HTTP downloader. FFmpeg decodes
  the local parts one at a time into a single AAC encoder, without writing
  decoded audio to disk. The M4A contains stereo AAC-LC at 48 kHz with a
  256 kbps target. ffprobe checks the result and supplies its duration.
- Only multipart joins run one at a time. Each enforces a 1 GiB cumulative
  input budget and a 1 GiB output limit during writes. If a part fails or a
  transfer needs fragmentation, no partial album is published. Cancellation
  stops the Job and its encoder; a retry uses a fresh working folder.
- The server checks tools and temporary disk space before accepting a join,
  at launch, and before the policy evicts files to make room for a wanted
  join. Missing tools also protect existing multipart joins from eviction.
  Temporary space is separate from the Download limit. The limit counts
  the sum of per-part estimates, capped at the maximum output size, until
  the file's actual size is known.

## Downloads

A *Download* points to a Bilibili Source's current saved audio file.

- **A Download Job** has the kind `download_source` and the target
  `source:<id>`, so one Source has at most one active download.
- **The program** calls `download` with the Source's locator, its quality, the
  working folder, and the login file, if any. It then checks the file the plugin
  named: a bare name directly in the folder, opened without following links, a
  regular file, not empty, at most 1 GiB, and with an extension of an AAC audio
  type (`m4a`). An unusable artifact fails the attempt without counting toward
  the plugin circuit breaker.
- **Failures** follow [Jobs](Jobs.md#failures-and-retries). The plugin sorts
  yt-dlp's errors by their types first: a connection error, a timeout, or
  an ordinary server outage is a `NetworkError`, which waits; a refused
  login is an `AuthError`; and a 404, a 410, or a geo-restriction is
  *gone*, which makes its
  standalone Source *unavailable* for good. A missing part of a joined album
  fails its Job without marking the album unavailable. Other site errors,
  including ones the plugin doesn't recognize, are faults. A download
  adapter fault ends the Job instead of repeating it; *gone* marks the
  standalone Source unavailable.
- **A video for members** needs a login when none was sent. With a login it is
  a fault, not an `AuthError`, since the account may simply not be a member, and
  a working login shouldn't need signing in again.
- **A refusal stops the request.** HTTP 403, 412, and 429 produce
  `provider_refused`; unexplained HTTP 567 produces `response_unknown`.
  Neither revokes a login or counts as a plugin fault. A durable Hold blocks
  overlapping requests, including manual Retry and storage policy retries.
  Listeners can still play a saved file or add a file they already have.
  On upgrade, ambiguous earlier attempts are held rather than replayed.
- The [download policy](Download%20policy.md) tracks final Download reservations.
  Temporary space for joins is checked separately, not allocated in advance.
  A full disk fails the Job and its working folder is removed.

### Selecting a downloader

The default downloader key is `bilibili`. To use a different registered
Source Downloader, set its key in `medleyplay.toml` and restart the
server. Enable the plugin that owns the key separately. This example
assumes a plugin registered `bilibili.example`:

```toml
[download_backends]
bilibili = "bilibili.example"
```

In its `Plugin` metadata, the alternate adapter declares its key, site,
and revision with `DownloadBackend`. The key must be registered by that
plugin on `SOURCE_DOWNLOADER`. Increase the revision when the adapter
changes independently of Medleyplay. Metadata lookup, login, and the
configured route still belong to the site, not to the adapter.

The Job process loads only the selected plugin and checks the declaration
before calling it. Automatic retries use the same backend identity and
route, or stop. An unavailable backend does not fall back to another one.
An explicit Retry creates a fresh Job using the current selection, but
changing adapters does not clear a Download Hold. A join still records
FFmpeg as the producer of its saved file.

### Publishing a Download

The download Job and manual upload use the same path. After the writer stops,
the core rechecks the staged file and links it to a new name, such as
`downloads/7-<generation>.m4a`. It syncs the bytes and the directories before
committing the Download pointer. A name collision fails rather than overwriting
audio. Files with older names remain readable through their stored pointers.

A rollback leaves the previous pointer and its bytes intact. The cancelled Job
cannot publish after a manual replacement wins the same database write
transaction. Play and storage policy also recheck the pointer when queuing work,
so they cannot schedule a download over a file just added by hand.

The server reclaims retired audio during storage policy evaluations and at
startup. Live upload staging and inputs of active silence Jobs are kept during
policy evaluations. An open audio stream keeps reading its original file.
If playback reads a name just before it is reclaimed, it checks the current
name once before giving up. A silence result applies only to the same file
it read; if the file changes or a request lacks a verifiable identity, find
the gaps again.

## Playing a Download

- **A Bilibili Source with a Download** plays from its file, whatever the
  Source's state and whatever its plugin's health: a video removed since, or a
  plugin turned off or faulted, doesn't stop a Download playing. This changes
  [Playback](Playback.md), where a Source plays only when it is *ok*. The file
  goes through the same checks as a Library file: the core opens it without
  following links, requires a regular file inside `downloads/`, and serves it
  with Range.
- **One without a Download** answers *preparing* with its Download Job, using
  the caller's login when it is valid. A file that vanished is downloaded again.
  When its last download failed, the answer is that failed Job, which the
  household retries, so playing a Track again and again doesn't ask the site
  again and again.
  An *unavailable* Source without a Download is unplayable and starts no Job, as
  is one that no plugin that is on downloads.
- **A Library Source still wins** over a Bilibili one that must be downloaded,
  as a ready Source wins over one being prepared.
- **A Download the household added by hand** plays the same way; its backend is
  `manual`. See [Manual downloads](Manual%20downloads.md).

## Video details

A Track's title, description, chapters, and cover can be read from the site, only
when someone asks. The `bilibili-details` plugin does it, apart from `bilibili`,
so its faults never stop Downloads; what it reads, how it is asked, and what
follows a refusal are in [Track details](Track%20details.md#enrichers).

- **It reuses the plugin's yt-dlp wrapper and info readers,** and reads the video
  alone: no media is downloaded, and a video with no formats is read all the
  same. With the playlist expansion off, the first part of a multi-part video
  answers, and its title has the part's title removed.
- **The cover is fetched through the same handler as the page,** so the
  household's proxy applies to it, a bypass list can't skip it, and it is asked of
  Bilibili's image hosts only. A cover that can't be fetched, or is longer than
  10 MiB, leaves the text without one.
- **The site's refusals are told apart:** a 403 or 412, the rate limit, and the
  risk-control codes 352, 401, and 412 in yt-dlp's error are a refusal to read
  the video's details. A video that is removed or needs a login is gone for
  that Track only; a lost connection waits, as a Download's does.

## Progress over SSE

- **`GET /api/events`** streams Server-Sent Events, with FastAPI's own
  `EventSourceResponse`, to any signed-in browser. Each event is a `job` event
  holding the Job as `GET /api/jobs` shows it.
- **An event is sent** when a Job is submitted, changes state, or reports
  progress; progress is sent at most four times a second per Job.
- **The stream starts with a `ready` event** once it hears every change: the
  connection opens before the stream subscribes, so a browser asks
  `GET /api/jobs` after `ready`, and misses nothing.
- **No replay:** a browser that reconnects waits for `ready` and asks again, so
  events carry no ids. FastAPI's own comment every 15 seconds keeps a quiet
  connection open.
- **Each event is the Job as it stands when sent,** so a quick Job may skip a
  state between two events; its last event is always its last state.
- **A slow browser can't hold the server back:** each connection has a bounded
  queue. A progress event that doesn't fit is dropped, since the next one
  replaces it; a change of state that doesn't fit closes the connection, so that
  browser reconnects and asks again.
- **A stream ends with its session:** the stream checks its session every 15
  seconds, busy or quiet, so signing out ends it.
- **One stream per page.** Over plain HTTP a browser opens about six connections
  per server, so a page holds one stream; sharing it between tabs is step 7.
- **The runner and the services publish after their commit,** from any thread,
  to a hub on the server's event loop.

## The bilibili plugin

- **One module holds every call to yt-dlp,** which has no type hints, and returns
  typed values, as the fsspec plugin does for fsspec.
- **yt-dlp runs as a library** with a quiet logger, no playlist expansion, no
  post-processing, and `bestaudio` limited by the chosen quality. Bilibili's
  audio is an `m4a` stream, so no ffmpeg is needed.
- **The yt-dlp module is thin and marked unverified** until 5b: it maps yt-dlp's
  info into the plugin API's models, and nothing else knows yt-dlp's shape. The
  readers of the info are checked against a recorded answer; the module's options
  and errors are not yet.
- **Its failures are sorted** by yt-dlp's error types as in
  [Downloads](#downloads). An error yt-dlp marks *expected* is an answer only
  when the plugin recognizes it, such as a removed or region-locked video; the
  extractor failure seen today is not expected, so it is a fault.
- **The format** is the best audio-only AAC stream at or below the chosen
  quality; a video without one, such as an old one with only a muxed stream, is
  *gone* for the MVP, with the codec in the message.
- **`av` to `BV`** is the site's published conversion, tested on known pairs.
- **The kept cookies** are `SESSDATA`, the session, and `buvid3`, the device id,
  for `.bilibili.com`; the list is the plugin's data, checked again in 5b.
  `bili_jct`, which authorizes changes to the site account, is dropped, so a
  leaked copy can't change the account. `SESSDATA` alone is still a full
  session: it can read anything the account can.

## The yutto fallback

yutto was to be the fallback for a broken yt-dlp. It is deferred, since its
command can't stand in for yt-dlp without risking what medleyplay never does:
asking the site again after it has said no.

- **A broken tool and a refusal look alike.** The fallback would run only when
  yt-dlp's extractor fails, never on a refusal, but a refusal can arrive as a
  page the extractor can't parse, as *Unable to extract initial state* did
  before the same request got a 412. Falling back then means switching tools
  after the site said no.
- **yutto retries a refusal itself:** any HTTP error, a 412 included, is tried
  four more times, and that can't be turned off.
- **Its command reports little:** most failures, a removed video and a refusal
  among them, end with exit code 0 and no file, so a removed video couldn't be
  told apart to mark it *gone*.
- **It needs guarding:** it can return FLAC or Dolby audio in an `.m4a`, and it
  reads the machine owner's own `~/.config/yutto` login when it is given none.

It is reconsidered when yt-dlp breaks in a way yutto would fix and the site is
not refusing either. It would then be a separate command, never imported, since
yutto is GPL-3.0 and medleyplay is MIT.

## What the API shows

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/me/linked-accounts` | Signed in | The caller's linked accounts: site, state, expiry, when saved |
| `PUT /api/me/linked-accounts/{site}` | Signed in | Saves a login from a cookies file; 422 when it holds no session |
| `DELETE /api/me/linked-accounts/{site}` | Signed in | Removes the login; 204, also when there is none |
| `POST /api/links/lookup` | Signed in | A link's or code's video: title, uploader, parts with any existing Track, qualities; or `readable: false` and why |
| `POST /api/links` | Signed in | Adds the chosen parts as Tracks and starts their Downloads |
| `GET /api/tracks/{id}/download` | Signed in | Where a site Track's Download stands |
| `PUT /api/tracks/{id}/download` | Signed in | Adds the file in the body as the Track's Download; see [Manual downloads](Manual%20downloads.md) |
| `GET /api/events` | Signed in | `ready`, then a `job` event each time a Job changes, over SSE |
| `POST /api/tracks/{id}/playback` | Signed in | Now also plays a Download, or answers *preparing* with its Job |
| `GET /api/proxies/{site}` | Admin | The proxy set, or null: its scheme, host, port, whether it has a login, and when it was saved |
| `PUT /api/proxies/{site}` | Admin | Sets the proxy from the URL in the body; 422 for another shape, never echoing it; 404 for a site no plugin takes one for |
| `DELETE /api/proxies/{site}` | Admin | Removes the proxy; 204, also when there is none |

## Testing

- **The core, through the test plugin `tube`,** which answers for `bilibili`
  with scripted videos, in a real plugin host and real Job processes: the
  allowlist, short links, looking up, adding twice, a part already in the
  catalog, choices the video doesn't offer, Download completions, playing a
  Download, and a plugin that names a link off the site or a file outside its
  folder. The plugin API's models refuse a video id that is a path or a link.
- **Linked accounts** against an in-memory stand-in for the Keychain: saving,
  replacing, removing, a Keychain that doesn't answer, a login copy in a real
  Job process that is owner-only and gone afterwards, an `AuthError` marking the
  login *needs sign-in*, a late one leaving a newer login valid, and a failure
  message with the login redacted. One test saves to and removes from the real
  Keychain, run by hand on macOS with `MEDLEYPLAY_KEYCHAIN_TEST=1`.
- **Downloads:** a file the plugin names outside its folder, behind a link,
  empty, or of another type fails the attempt; files no Download names are swept
  at startup; a Download still plays when its Source is unavailable since.
- **SSE:** a published change reaches every subscriber from another thread;
  progress is paced; a full queue drops progress and ends on a change of state;
  a stream hears a Job until it succeeds, and ends with its session.
- **The plugin:** canonicalizing every link shape, `av` to `BV` on known pairs,
  short links against a stand-in for the web and the fetch against a local
  server, cookies files with and without a session, and the yt-dlp module
  against a fixture made from yt-dlp's extractor, with its failures sorted by
  yt-dlp's real exception types. The contract kits run against it.
- **The proxy:** parsing every accepted and refused shape; the service against the
  in-memory Keychain; the API, including a 422 that never echoes the URL; yt-dlp
  and the short-link hops against proxies on `127.0.0.1` that record what they are
  asked and refuse every tunnel, with the bypass lists set to name Bilibili's hosts
  and the machine's other connections refused; and the Jobs and lookups of the
  test plugin `tube`, which echoes the proxy it was handed.
- **Video details:** the plugin against the recorded answer of a real video, with
  yt-dlp at a stand-in; the cover fetched through a proxy on `127.0.0.1` that
  records what it is asked, with the bypass lists naming the image host; and each
  kind of refusal sorted from yt-dlp's real error types.
- **Never live:** no test contacts Bilibili; a live check is an opt-in marker
  run by hand, in step 5b.

## Left for later steps

- **Step 5b:** once the site answers yt-dlp again, a newer yt-dlp, a recorded
  fixture, and a live check. The yutto fallback is deferred; see
  [The yutto fallback](#the-yutto-fallback).
- **Step 6:** the Mode, Offline links, the storage limit, and removing Downloads.
- **Step 7:** linked accounts in Settings, and changing a Source's quality. The
  add dialog, a Track whose video can't be read, and adding its file by hand are
  in [Manual downloads](Manual%20downloads.md).
