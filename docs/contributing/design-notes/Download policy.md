# Download policy

> [!NOTE]
> **Status: designed (step 6a); not built yet.** This note describes how
> medleyplay decides which Bilibili Tracks keep a Download on the server's disk:
> smart playlists and their rules, the *Keep downloaded* switch, the storage
> limit, and the pure `plan` that downloads what is wanted and removes what must
> go. What the policy must do is in [MVP](MVP.md#enforce-the-policy); why it is
> all in the core is in [Architecture](Architecture.md#policy). The Mode, which
> holds Downloads while Offline, is step 6b.

## Contents

- [Principles](#principles)
- [Smart playlists](#smart-playlists)
- [Reusing facts while listing playlists](#reusing-facts-while-listing-playlists)
- [Rules](#rules)
- [The wanted set](#the-wanted-set)
- [Settings](#settings)
- [Storage use](#storage-use)
- [What may be removed](#what-may-be-removed)
- [Planning](#planning)
- [Removal order](#removal-order)
- [Applying a plan](#applying-a-plan)
- [Evaluating](#evaluating)
- [What the API shows](#what-the-api-shows)
- [Testing](#testing)
- [Left for later steps](#left-for-later-steps)

## Principles

Removal deletes the household's files, so the policy is built to fail closed:

- **Nothing is removed without a limit.** The default is no limit.
- **Nothing irreplaceable is removed:** a Download that can't be downloaded
  again stays, whatever the limit.
- **Nothing recent is removed:** a file downloaded, served, or wanted in the last
  day stays, so a rule typo or a lowered limit can be undone before it costs
  anything.
- **A removal makes room for a Download that starts,** or brings use back under
  a limit; it never happens for its own sake.
- **An evaluation that can't read its state removes nothing.**

## Smart playlists

- **A smart playlist is a Playlist with rules** in place of entries. The
  `playlist` table gains `rules`, JSON or null, and `keep_downloaded`, a
  boolean. A Playlist with rules has no entries; one without rules is the
  ordered list it is today.
- **`PUT /api/playlists/{id}`** takes `track_ids` for a plain Playlist, or
  `rules` for a smart one, never both, plus `keep_downloaded` for either. The id
  is still chosen by the client, so creating one stays retry-safe, and putting a
  smart playlist over a plain one, or back, replaces it whole.
- **Any Playlist can be *Keep downloaded*,** plain or smart. The MVP named the
  switch on smart playlists; a plain Playlist of songs for the car is the
  commonest wish, and to the policy both are a set of Tracks. `PUT
  /api/playlists/{id}/keep_downloaded` switches it alone, as often as sent.
- **Every Account has *Favorites*,** a smart playlist of its favorite Tracks that
  the server keeps, marked `builtin: "favorites"`. It is made with the Account,
  and whenever the server starts for an Account without one, so a restored
  database gains it too; a unique index keeps it to one. It can't be renamed,
  given other rules, or deleted, which answers 409; only its *Keep downloaded*
  switch changes, off at first. Upgrading kept an Account's oldest smart
  playlist of exactly its favorites as its Favorites, rather than adding a
  second. A built-in Playlist is a Playlist like any other to the policy.
- **`GET /api/playlists/{id}`** of a smart playlist lists the Tracks its rules
  match now, newest added first, with how many there are and the estimated size
  of the ones without a Download, so the household sees what a switch would
  keep before turning it on.

## Reusing facts while listing playlists

> [!NOTE]
> **Status: implemented.** This section changes only how a list
> of Playlists reads the facts its rules need. It does not change rule matching,
> the download policy, the API shape, or caching between requests.

### Goal and scope

`CatalogService.list_playlists` shares the owner's Track facts across the
smart playlists it returns. The facts include ratings, favorites, plays,
Source kinds, and which Tracks are songs of a split file.

Read those facts at most once per call, then evaluate the smart playlists
that need them against that same mapping. When only built-in Favorites
has stored rules, a narrower read can skip the mapping altogether.

### Design

| Part | Responsibility |
| --- | --- |
| `CatalogService.list_playlists` | Own a lazy facts reader for this call, its Account, and its existing database session. |
| `track_facts` | Build the owner's facts using its existing rating, Source, and split-file rules. |
| Playlist conversion | Read each stored rule once. Use the narrow Favorites read when eligible; otherwise ask for facts only for readable rules. |
| Rule matching | Read the supplied facts without changing them, keeping the current matcher and result ordering. |

The lazy reader keeps even an empty mapping. A list containing only plain
Playlists or unreadable rules does not read Track facts. The reader and its
mapping are discarded when the call returns or raises; neither lives on the
service, in a module, or in the response cache.

Single-playlist reads and responses to writes continue to obtain fresh facts.
Rating-import previews and download-policy evaluation keep their existing
readers. No new public interface, dependency, schema, or heavy-read lock is
needed.

Keep the existing clock calls at playlist conversion: each playlist's
time-dependent rules receive the time they do today. Sharing facts does not
freeze the clock between calls or promise a new database transaction snapshot.
When a list uses the shared facts, its readable smart playlists use the
first facts read for that call, including when another request changes
the catalog meanwhile.

Request-local reuse is preferred to caching whole responses: rules such as
*added within seven days* can change their results without a database write.
The download policy and general smart playlists still use the same rule
evaluator.

### Listing built-in Favorites alone

If the built-in Favorites playlist is the only playlist with stored rules
and those rules parse as `FAVORITES_RULES`, read only the Account's favorite
Track IDs. Plain playlists can be present. The query excludes a file with a
Source that has split songs, but an eligible child can still match. SQLite
sorts by added time, then Track ID, both descending.

A different rule in Favorites, or any other stored rule, uses the shared
matcher. Missing and unreadable rules keep their ordinary results. Single
reads, writes, the download policy, and playlist fields are unchanged. This
specialized query does not translate user rules or save results between
requests.

In seven alternating local pairs at 9,600 synthetic Tracks, the playlist
response with sparse favorites fell from a median of 455 ms to 13 ms.
Every pair was faster. Empty and dense Favorites also improved in every
pair. All responses matched, including the control with another smart
playlist, which still uses shared facts.

With the same browser build on both sides, the Match lyrics confirmation
appeared sooner in six of seven early openings on a simulated slower
network. The median saving within pairs was 341 ms (55%) from selection
to a frame after the control became usable. The first visible Track rows
showed no dependable change. These are synthetic measurements, not
production latency or exact paint timings. Lyrics search consent is
unchanged.

### Behavior and tests

- [x] Multiple readable smart playlists, including Favorites, share one read of
  facts; an empty catalog also reads facts only once.
- [x] Plain-only, unreadable-only, and empty lists do not read facts.
- [x] Mixed lists retain each Playlist's fields, unreadable-rule errors, and
  order: built-ins first, then name and ID. Plain entries retain their order;
  smart matches remain newest first, with the Track ID breaking date ties.
- [x] Each Account uses only its own favorites, ratings, and plays. A later call
  sees committed changes to those values, catalog details, Sources, and splits.
- [x] Relative-day boundaries, album-rating fallback, and split-file membership
  remain the same. Single-playlist reads and write responses remain fresh.
- [x] A failed read leaves no saved facts for another call.

Use the existing application and API tests with their database and fake clock.
Assert results through `CatalogService` and the HTTP API. For the resource
contract, observe database reads during the public list operation: adding
smart playlists must not add more reads of the catalog facts. Keep elapsed-time
assertions out of unit tests.

Plain-only and empty cases deliberately omit built-in Favorites, as a stored
catalog awaiting repair might. They are defensive fixtures, not normal new
Accounts.

### Performance acceptance

Before comparing, freeze the baseline and candidate revisions, dependencies,
fixture, and measurement script. Use synthetic catalogs of 1,920 and 9,600
Tracks with one, five, and ten readable smart playlists, plus plain-only,
mixed, empty, and unreadable-rule controls. Run seven alternating pairs for
each case on the same host without concurrent builds or profilers. Compare
complete response bodies as well as timing; account, clock, and catalog state
must agree within each pair.

Keep the change only if the ten-playlist case at 9,600 Tracks has a median
per-pair percentage saving of at least 50% and is faster in at least six of
seven pairs. Every control, including the single-playlist case, must avoid
median per-pair regressions exceeding both 10% and 5 ms. Facts are built once
per list call that needs them and never for a list that does not.

Sample host load throughout both sides. If any sample exceeds 85% of the
host's logical CPU count, reject the whole comparison rather than dropping
pairs or relaxing the limits. Record this as a local comparison, not
production evidence; never use the household's library. A profiling sample
is diagnostic evidence, not a timing result. Run the focused application and
API checks locally; the normal CI gates still apply before merge.

The local paired comparison meets these gates. With 9,600 synthetic Tracks
and ten smart playlists, separate median response times are 3,731 ms and
643 ms; the median per-pair reduction is 82.9%, with every pair faster.
Plain, mixed, empty, unreadable-rule, and single-playlist controls remain
within the limits. These are API measurements, not browser or production
latency claims.

## Rules

Rules are a typed, versioned schema. The domain holds them as plain dataclasses
and matches them; the application reads and writes their JSON with Pydantic, so
the domain stays free of frameworks.

```json
{
  "version": 1,
  "match": "all",
  "conditions": [
    { "field": "favorite", "op": "is", "value": true },
    { "field": "rating", "op": "at_least", "value": 4 },
    { "field": "artist", "op": "contains", "value": "周杰伦", "negate": true },
    { "field": "added", "op": "within_days", "value": 30 },
    { "field": "source_kind", "op": "is", "value": "bilibili" }
  ]
}
```

| Field | Operators | Value |
| --- | --- | --- |
| `favorite` | `is` | `true` or `false` |
| `rating` | `is`, `at_least`, `at_most`, `unrated` | 1–5 stars; none for `unrated` |
| `play_count` | `at_least`, `at_most` | 0 or more |
| `last_played` | `within_days` | 1–3650 days |
| `added` | `within_days` | 1–3650 days |
| `title`, `artist`, `album` | `contains`, `is` | 1–512 characters |
| `source_kind` | `is` | A Source kind, such as `bilibili` or `library` |

- **`match`** is `all` or `any`, over 1–20 conditions, one level deep.
- **`negate: true`** turns any condition into its opposite, such as *artist
  doesn't contain*, so no field needs its own negative operators.
- **A rule is the owner's view:** `favorite`, `rating`, `play_count`, and
  `last_played` are the owning Account's own.

| A Track the owner never touched | Reads as |
| --- | --- |
| `favorite` | `false` |
| `rating` | none: only `unrated` matches it, and no bound does |
| `play_count` | 0 |
| `last_played` | never: no `within_days` matches it |

- **Days are instants:** *within 7 days* is within 7 × 24 hours of now, its
  boundary included.
- **Text is compared normalized:** Unicode compatibility folding (NFKC), then
  case folding, on both sides, so full-width letters and decomposed accents
  match their plain forms. Simplified and Traditional Chinese are different
  text: 周杰伦 doesn't match 周杰倫. `artist` is the Track's artist string as
  stored; splitting several artists is later.
- **A Track's `source_kind`** matches when any of its Sources has that kind.
- **Rules are checked when saved;** an unknown field, operator, or version is a
  422 naming it.
- **A version newer than the server reads is never half-read.** A stored rule a
  server can't read, after a downgrade say, makes its Playlist *unreadable*: it
  shows no Tracks, and every evaluation [fails closed](#evaluating) until the
  rule is saved again. A later version brings a function that upgrades each
  older document on read.
- **Matching is a pure function** of the rules, one Track's facts as one Account
  sees them, and the time. It runs in Python over a snapshot of the catalog: a
  household's catalog is thousands of Tracks, and one function serves the
  playlist view, the policy, and the tests.

## The wanted set

- **A Track is *wanted by* an Account** when one of that Account's *Keep
  downloaded* Playlists holds it. The wanted set is every Track any Account
  wants.
- **Computed at each evaluation, not stored.** The MVP's `wanted_by` table would
  be a cache of the rules and Playlists that must be kept in step with every
  favorite, rating, play, and rule change; computing it can't go stale. What it
  would have shown, why a Download is kept, comes from the same computation in
  `GET /api/storage`.
- **Only Tracks with a site Source count.** The snapshot reads Tracks with a
  site Source, such as a Bilibili part, and the facts their rules need; a
  Track whose audio is only in Libraries is never the policy's concern.
- **A wanted Track needs a Download** when it has no Library Source in state
  *ok* and none of its site Sources has a Download. A Library's being offline
  doesn't count, so an unplugged drive doesn't start a burst of Downloads that
  turn unwanted when it returns.
- **One Download per Track:** when a Track has several site Sources, the policy
  downloads the one with the lowest id that it can download. Every Download of a
  wanted Track is wanted.

## Settings

- **A `setting` table** holds the household's settings as one JSON document,
  validated by a Pydantic `Settings` model with a version, so adding a setting
  needs no migration.
- **`storage_limit`** is the most bytes Downloads and cache copies may use, or
  none, the default.
- **`removal_order`** is `least_favorite`, the only order in the MVP.
- **A revision guards every change.** `GET /api/settings` returns the document
  with its revision; `PUT /api/settings`, for an admin, takes the whole document
  with the revision it was read at, and a stale one is a 409. So a forgotten tab
  can't lower the limit over a newer change.

## Storage use

- **What the limit counts:** each Download's size, each cache copy's size on
  disk, and the reservation of each download Job the policy or anyone else
  started. The database isn't counted.
- **A reservation** is the Job's estimated size: the Track's duration times the
  chosen quality's bitrate, plus a tenth; `best` counts as 192 kbps, and a Track
  of unknown duration counts as 16 MiB. A Job's reservation ends with the Job.
- **The disk is guarded too, with or without a limit:** a Download starts only
  while the data folder's disk keeps the larger of 2 GiB and 5% of the disk free
  beyond every reservation. The guard and the limit are both counted down
  candidate by candidate as a plan starts Downloads.

An admin can separately inspect **managed file sizes**. This read does not
evaluate the policy. It sums regular file lengths in the Downloads, prepared
audio cache, and original artwork folders, and in each numeric thumbnail recipe
folder (including its marker files). It also measures the SQLite database, its
log, shared memory and rollback journal, and the server's TOML file. It does
not open any of these files. Library originals, Job folders, unrelated files
and reservations are outside this measurement.

These are logical bytes, not allocated disk blocks. A missing file counts as
zero, links are not followed, and a hard-linked file counts only in the first
category above that contains it. Files may change during measurement. Requests
share a scan and reuse its result for a minute; ordinary quota reads never
start one.

## What may be removed

A Download may be removed only when **all** of these hold:

- **It is unwanted:** no Account's *Keep downloaded* Playlist holds its Track.
- **It is replaceable:** its Source is *ok*, a plugin that is on downloads its
  site, and the Download wasn't added by hand. A Download of a video since taken
  down, or of a site whose plugin is off, or a file the household added (backend
  `manual`, see [Manual downloads](Manual%20downloads.md)), is the only copy there
  will be, so it stays. It still counts toward the storage limit, and a limit only
  such files exceed removes nothing.
- **It is at rest:** it wasn't downloaded, served, or wanted in the last 24
  hours. *Served* covers a device playing it, whose player asks for range after
  range; *wanted* gives a household a day to undo a rule or Playlist change.
- **No Job is active for its Source.**

A **cache copy** may be removed once its file wasn't written or served in the
last 24 hours; it is always replaceable from its Library.

## Planning

`plan(state) -> Plan` is a pure function in the domain. The state is a snapshot
read in one transaction: the wanted set and who wants each Track, every Download
with its size and when it was downloaded, last served, and last wanted, the cache
copies, the active and failed download Jobs, which sites a plugin downloads, the
valid linked accounts, the limit, the free space, and the time.

1. **Candidates** are the wanted Tracks that need a Download and that the policy
   can start now: a plugin that is on downloads the Source's site, the Source is
   *ok*, no Job is active for it, and its last failure, if any, is
   [due a retry](#retrying-a-failure). They are taken most favored first: the
   removal order reversed.
2. **Each candidate in turn** is started if, after removing what may be removed,
   its reservation fits under the limit and the disk guard. Room is made by
   removing cache copies, least recently used first, then removable Downloads in
   [removal order](#removal-order), only as much as this candidate needs. A
   candidate that can't fit even so is skipped, and the next, smaller one may
   still fit.
3. **Over the limit after that,** as when an admin lowers it, removable files
   are removed in the same order until use is back under the limit. When even
   removing all of them wouldn't get there, because what may not be removed is
   over the limit alone, nothing is removed: removing would cost files and still
   not meet the limit.
4. **At most two Downloads are active at once,** counting every download Job
   already waiting, queued, or running, the household's own included; the rest
   wait for the next evaluation, which a finishing Download requests. So a large Playlist never floods the queue, and a Track
   someone plays never waits behind hundreds.
5. **The plan reports what it couldn't do:** wanted Tracks waiting their turn,
   wanted Tracks that don't fit under the limit, ones blocked by the disk guard,
   ones whose last download failed, and ones no plugin can download.

- **Rules win:** a wanted Track takes the place of a Download nobody asked to
  keep. The MVP downloaded first and removed after; making room first is the
  same outcome without ever going over the limit.
- **A plan never removes without a limit,** and never removes what
  [may not be removed](#what-may-be-removed).
- **Idempotent:** applying a plan exactly as planned, then planning again,
  plans nothing more, which a Hypothesis property checks.

### Which login downloads

The Account with the lowest id that wants the Track and has a valid linked
account on the site, or else the lowest that wants it, with no login. That
Account is the Job's requester, so the runner lends its login and no other. The
quality is the one the Source was added at.

### Retrying a failure

- **A wanted Source whose last download failed** is retried by the policy a day
  after that failure, and again a day after each failure since, three times in
  all. Then it waits for the household to retry it, and `GET /api/storage` lists
  it as failing.
- **Saving a login again** makes every wanted Source that failed for want of one
  due at once. Resetting a faulted plugin asks for an evaluation but clears no
  failure: the plugin's fault isn't the Source's, and its retry is a day away at
  most.

## Removal order

**Least favorite**, the MVP's order, decides which removable Download goes
first:

1. Tracks that are no Account's favorite, before favorites.
2. Then by the best rating any Account gave, unrated first.
3. Then least recently played by anyone, never played first.
4. Then oldest added, and then by Source id, so the order is total.

## Applying a plan

- **Removals first, then Downloads,** so the room is there before a Job
  reserves it.
- **The removals are checked again where they happen, and go together or not at
  all,** since the plan's Downloads were sized to fit once all of them are gone.
  The transaction takes the write lock with its first statement, then plans the
  removable files again from the rows as they are now. Every planned removal
  must still qualify, and each Download must still name the same file.
  Commit the row removals together before unlinking the retired files. A
  failed commit leaves the current files intact. If cleanup is interrupted,
  startup reclaims files with no current Download or active silence input.
  A replacement uses a new name, so cleanup never deletes its bytes.
  Cache copies are unlinked separately.
- **Confirm room before starting work that depended on removal.** Use current
  disk space, the storage limit, and active reservations without counting
  further removals. A failed unlink or an open reader can leave the disk
  space in use after the Download row is gone.
- **A plan is acted on fresh or not at all.** When anything requested an
  evaluation after the snapshot was read, or a planned removal no longer may
  go, the whole plan is dropped, its Downloads too, and the policy asks for the
  next evaluation, which plans from what changed.
- **The snapshot is one transaction,** begun by hand: the SQLite driver begins
  one only before a write, so its reads would otherwise each see the latest
  commit.
- **A Download action** submits a download Job as adding does, through
  `DownloadService`, whose entry point for the policy takes the requesting
  Account, doesn't return a failed Job in place of a new one, and skips a
  Source downloaded since the snapshot. A Download that won't start after its
  room was made, as when its plugin faulted in between, leaves that room for the
  next evaluation: the files removed were ones nothing kept.
- **A cache removal** unlinks the copy if it is still at rest; the next play
  prepares it again.
- **Last served** is a new `last_served_at` column on `download`, set when the
  audio route opens the Download, and written at most once a minute per
  Download. **Last wanted** is `last_wanted_at`, set for every wanted Download
  by each evaluation that applies. A cache copy's last served time is its access
  time, which the audio route sets at most once a minute, so its modified time,
  part of the audio's `ETag`, never changes.

## Evaluating

- **One evaluation at a time,** on a thread of its own, starting 5 seconds after
  the first request, so a burst of changes is one evaluation. A request while
  one runs marks the next as due.
- **Requests come from** a download Job finishing, a favorite, a rating, a play,
  a Playlist or its rules changing, a Track added, a Library scan finishing, a
  plugin turned on or reset, a login saved, an Account deleted, and the
  settings. Rules on time, such as *added within 30 days*, need one an hour,
  which also backs up any request missed.
- **At startup** the server evaluates once, after the sweeps.
- **It fails closed:** an error reading the snapshot, or a Playlist whose rules
  are unreadable, aborts the evaluation before it plans anything, and the error
  shows in `GET /api/storage`. An action that fails is logged; the others still
  apply.

## What the API shows

| Route | Who | Does |
| --- | --- | --- |
| `PUT /api/playlists/{id}` | The owner | Saves a plain or smart Playlist and its *Keep downloaded* switch; 409 for Favorites |
| `PUT /api/playlists/{id}/keep_downloaded` | The owner | Switches *Keep downloaded* alone, for any Playlist, Favorites included |
| `GET /api/playlists/{id}` | The owner | A smart playlist's current Tracks |
| `GET /api/settings` | Signed in | The household's settings and their revision |
| `PUT /api/settings` | An admin | Replaces the settings at a revision, and evaluates |
| `GET /api/storage` | Signed in | Use by Downloads, cache copies, and reservations; the limit and the free space; the wanted size, in total and by Account; what the last evaluation couldn't do, and why; and its error, if it failed |
| `GET /api/storage?limit=<bytes>` | An admin | What a plan at that limit would remove and start, without doing it |
| `GET /api/storage/inspection` | An admin | Managed file sizes and selected startup settings, without paths, file contents or database rows |

## Testing

- **`plan` by Hypothesis properties** over generated snapshots:
  - with no limit, nothing is removed;
  - nothing that [may not be removed](#what-may-be-removed) is removed:
    wanted, irreplaceable, at rest, or with an active Job;
  - every Download started is a candidate, no Source gets a second Job, and at
    most two Downloads are active after the plan;
  - the reservations started, and the use left, are within the limit and the
    disk guard, counted together;
  - the files removed are a prefix of the removable ones in order, cache copies
    first, and no more than the started Downloads and the limit needed;
  - applying a plan exactly, then planning again, plans nothing more;
  - applying it, completing its Downloads at sizes other than estimated, and
    planning until nothing changes, ends;
  - the plan doesn't depend on the order of the snapshot's rows.
- **Not a property:** raising the limit can remove more, since a large wanted
  Track that couldn't fit under the lower limit may fit under the higher one by
  making room.
- **Rules:** each field, operator, and `negate` by example, with the table of
  untouched Tracks; rules round-trip through JSON; a newer version, an unknown
  field, and too many conditions are refused.
- **Applying:** a plan whose removal was served since the snapshot, or that
  heard a change while planning, removes and starts nothing, cache copies
  included, and the next evaluation acts.
- **Through the services:** a *Keep downloaded* Playlist downloads its Tracks
  two at a time through the `tube` test plugin; lowering the limit removes
  removable Downloads, files and rows, and nothing else; a removed video's
  Download stays; a failed Job is retried a day later, and at once when the
  login is saved again; an unreadable rule stops every removal; a cache copy at
  rest goes first; the storage report counts what each Account keeps; an admin's
  preview removes nothing.

## Left for later steps

- **Smart playlists limited to N Tracks**, nested rules, rules on Playlists or
  Libraries, and splitting several artists.
- **A limit per Account**, and other removal orders.
- **The Mode**, which holds policy Downloads while Offline: step 6b.
- **The client views** for rules, the switch, storage, and the preview of a new
  limit, with the size a Playlist has yet to download: step 7.
