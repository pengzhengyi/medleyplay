# Downloads workspace

> [!NOTE]
> **Status: implemented.** Downloads separates transfers, recovery, and saved
> audio into three tabs in the browser and Mac app.

- [Navigation](#navigation)
- [Activity and recovery](#activity-and-recovery)
- [Downloaded order](#downloaded-order)
- [Acceptance checks](#acceptance-checks)
- [Out of scope](#out-of-scope)

## Navigation

Downloads has **Downloading**, **Action needed**, and **Downloaded** tabs in
that order. The shortcut bar stays beneath the global header. It places
**Search**, the Settings-style tabs, and **Inspect storage** next
to one another. The actions have neither a background nor a border at
rest. When space runs out, only the tabs scroll horizontally.
On a narrow page, the two actions show only icons, with accessible names,
tooltips, and touch targets. The outward arrow appears only beside the
visible **Inspect storage** label.

| Entry point | Behavior |
| --- | --- |
| **Search** | Select Bilibili and focus global search. Cancel a pending Library search without submitting or leaving Downloads. Hide the action if the Bilibili resolver is unavailable. |
| Tabs | Show one panel at a time. Left and Right arrows move between tabs; Home and End select the first and last. Changing tabs closes an open inspector and keeps filters and table sorting. Back and Forward select the tabs named by the address. |
| **Inspect storage** | Open **Settings → Downloads and storage** in the same browser tab, with the section expanded. The folder path, Copy, and Show in Finder don't depend on the settings or usage reads. Existing local and admin restrictions apply to Finder; only admins can inspect managed files. |

The rail opens `#/downloads` and keeps the stored `downloaded` key for
reordering preferences. The tabs use `section=downloading`,
`attention`, and `downloaded`. `#/downloaded` and `#/downloads?section=saved`
open **Downloaded**. `#/downloads?section=find` opens **Action needed** at
**Awaiting your choice**. `#/downloads?section=storage` opens the storage settings.

## Activity and recovery

**Filter activity** searches ongoing and failed downloads by title and
artist. It doesn't affect video lookups or the Downloaded table.

Active and failed rows show the cover, title, artist, and download status.
Duration, ratings, lyrics, playback, queue actions, and the regular song menu
are not shown in these tabs. Download actions appear where permitted.

- **Downloading** shows active Jobs, stages, and progress when known.
  **Queued**, **Waiting for Online**, scheduled retries, and Holds are
  distinct. A retry shows its earliest start time, not a promise.
- **Action needed** shows Tracks with a `download_failure_job_id`.
  It excludes failures dismissed from the list and those whose source is
  downloading again. Split songs use their owning album file for recovery;
  if it is missing, source recovery is unavailable. Dismiss each matching
  Job once. Dismissing a failed Download can hide unsaved Tracks from the
  Library and Up next, including siblings outside the filter. It neither
  deletes files nor erases diagnostics.
- **Awaiting your choice** under **Action needed** lists the signed-in
  Account's unfinished video lookups, including failures. A ready lookup shows
  the video title, or the lookup link if no title is available, beside
  **Choose parts**. If the list cannot be read, it shows an error and a way
  to retry. Reopening a saved result doesn't contact the provider again.
  **Choose parts later** closes the picker and focuses the lookup heading
  even if the address is unchanged or the lookups are still loading. It
  doesn't switch search scope or submit another lookup.

An ended Job leaves Downloading. The workspace reuses the Library's
catalog, private lookups, active Jobs, and event stream. The stream doesn't
replay events from before the first connection. On the first ready event,
reconcile the active list if its read has started. Reread the catalog after
the next paint to pick up work that ended in the gap. Use the Library's
refresh on reconnect. There is no other event stream or poller.

Open **Download details** beside the activity lists when there is room,
or in place of those lists on a phone. **Back to activity** preserves the
filter and returns focus to the opening control or its tab
if the row is gone. The inspector follows the Job ID instead of the row,
so it stays open and can refresh if the Job ends. Switching Jobs clears
the old snapshot and Copy action; late responses from an earlier
selection are ignored. Unavailable details and empty receipts are
different states. **Copy diagnostics** copies only the current Job's
sanitized snapshot.

The requester or an admin can inspect, cancel, or retry eligible download
Jobs. Only a lookup's owner can read it. A member's failure menu checks
Job ownership instead of inferring it from the Track. See [Manual
downloads](Manual%20downloads.md) for lookup, diagnostic, and dismissal
rules and [Download policy](Download%20policy.md#storage-use) for storage
measurements and eviction.

## Downloaded order

Downloaded uses the regular track table with **Filter**, **Columns**,
**Group by**, and sortable headers. It lists only Tracks whose
`downloaded` flag is set and starts with the most recently saved audio.
An explicit table sort takes precedence.

Track list and detail responses expose `downloaded_at` from the existing
Download data, read with the Sources rather than queried per Track. The
time records when the server saved the audio, including a manual upload
or replacement. It is not the Job's finish time, the Track's added time,
or the time a cache copy was made. A Track with several saved Sources
uses the newest time. Songs can inherit the time of their album file.

For equal timestamps, order by the ID of the Track or its album file,
then keep songs of the same file in segment order. Track IDs break
remaining ties. A saved Track from an older server that omits the
timestamp appears after dated rows.

## Acceptance checks

- [x] Tabs and saved-audio bookmarks show only the selected panel. On a
  phone, only the tabs scroll, the actions remain visible, and switching
  tabs closes the inspector without clearing the activity filter.
- [x] Search chooses Bilibili without submitting and cancels any pending
  Library navigation. Existing lookups can be reopened, and **Choose
  parts later** works at the same address.
- [x] The storage settings link opens the right section. The folder
  remains available if the usage read fails; member and admin controls
  follow the existing permissions.
- [x] Progress, split-album recovery, dismissal, and inspector focus
  continue to work. A newly saved Track appears in Downloaded without
  reopening the view.
- [x] Active and failed rows show only track identity and the relevant
  download status and actions. Downloaded retains the regular track table.
- [x] Catalog and detail agree on publication times for unsaved, replaced,
  and split audio. Downloaded starts newest first, keeps equal-time split
  songs in order, and honors an explicit sort.

## Out of scope

Provider keyword search, a paged history of ended Jobs, and removing saved
copies need separate designs. Downloads adds no dependency, API route, or
database migration.
