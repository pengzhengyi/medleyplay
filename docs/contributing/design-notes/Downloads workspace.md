# Downloads workspace

> [!NOTE]
> **Status: implemented.** The workspace brings existing download tools into one
> workspace. It does not add provider search, job history, or file removal.

## Scope

Put **Activity**, **Find**, **Saved**, and **Storage** under **Downloads** in the
Library navigation used by both the browser and the Mac app. Open Activity by
default. Keep the song table in Saved, and keep Downloaded bookmarks working.
The first component needs no new dependency, API route, or database change.

## Behavior

| View | What it shows |
| --- | --- |
| Activity | **Active** shows the current download Jobs. **Needs attention** shows download failures that haven't been dismissed, with their recovery actions. A title and artist filter searches only the current list. |
| Find | Paste a supported link or video ID and use the existing part and quality picker. **Awaiting your choice** lists this Account's unfinished lookups, including failed lookups. Reopen a saved result without another request to the provider. Confirming an add starts Downloads for the chosen parts; retrying an eligible part starts a Job for an existing Track without adding a duplicate or closing the lookup. |
| Saved | Keep the song table's filters, playback, and row actions. List Tracks with saved Downloads, not Tracks shown only because a download failed. |
| Storage | Show the Downloads folder location as permitted and the existing admin-only managed-file measurement. Link to storage settings for the existing quota controls. No workspace action removes a saved copy. |

Keep **Queued**, **Waiting for Online**, **Retry scheduled**, and a **Hold**
distinct. Say when a retry can start at the earliest, not when it will start.
Show the current stage and a percentage only when that stage reports one.
The stream does not replay events from before the first connection. After
the first ready event and the next paint, reread the catalog so a Job that
finished in the gap appears in Saved or Needs attention. If an active-list
read already started, reconcile it through the shared loader as well. On
reconnect, use the Library's existing refresh. There is no separate event
stream or poller.
A completed or cancelled Job leaves Active; the workspace does not yet list all
finished Jobs.

Open **Download details** beside Activity when there is room, or as a
full-width view on a phone. **Back to activity** preserves the filter and
return focus to the opening control, or to the Activity heading if the row
ended or disappeared. Keep the inspector keyed by Job ID, independent of the
row, so it stays open and can refresh if that Job ends. When another Job is
selected, immediately clear the old snapshot and Copy action. Ignore responses
from an earlier selection. Unavailable details and empty receipts are
different states. **Copy diagnostics** copies only the current Job's sanitized
snapshot, not raw logs, credentials, or local paths.

## Integration and constraints

| Boundary | Decision |
| --- | --- |
| Hash routes and rail | Use `#/downloads` for Activity and `#/downloads?section=find`, `saved`, or `storage` for the other views. Parse `#/downloaded` as Saved. Keep the stored `downloaded` rail key so reordering preferences survive. Point progress links to Activity, saved-file links to Saved, and **Choose parts later** to Find. |
| Library data | Reuse the current active Jobs, Track state, private lookup list, and event stream reconciliation. Do not poll a second list or use the generic Jobs feed to construct History. Keep Add link and Choose parts on the existing Library flow. |
| Details and actions | One details body serves the workspace and the dialog elsewhere. The server authorizes diagnostics, cancel, and retry for the requester or an admin, and saved lookups for their owner. The workspace reads Job ownership when a member opens a failure menu; it does not guess permissions from the Track. |
| Failed downloads | Needs attention uses `download_failure_job_id`, not `download_failed`; Saved uses `downloaded`. Split songs use their owning album file for source recovery. If the file is missing, hide source recovery. A retry refreshes the catalog and active Jobs; Needs attention excludes songs whose source file is downloading. The failure warning is the only entry to the Job's inspector. |
| Failure dismissal | Activity uses one title and artist filter; Needs attention does not expose additional song-table filters. Dismiss each matching Job once. Dismissing a household failure can hide unsaved Tracks from the Library and remove them from Up next, including siblings outside the filter that share the Job. It neither deletes files nor erases diagnostics. |
| Storage privileges | Keep the existing local/admin restrictions on opening Finder and the admin restriction on server-wide inspection. A non-admin view never requests the admin measurement. |

See [Manual downloads](Manual%20downloads.md) for the existing lookup,
diagnostic, and dismissal rules. [Download policy](Download%20policy.md#storage-use)
defines the storage measurements and owns eviction behavior.

## Acceptance checks

- [x] Routes round-trip, the rail opens Activity, and `#/downloaded` opens
  Saved. Back and Forward preserve the selected workspace section.
- [x] Active shows live progress, distinguishes waiting and retry states, and
  removes terminal Jobs after a refresh, including a Job that completed before
  the first ready event. Saved or Needs attention shows its outcome, and a
  late response cannot bring the ended Job back.
- [x] Needs attention excludes dismissed failures; Saved includes only saved
  Tracks. Two split songs sharing one failed Job use the owning file for
  recovery and dismiss the Job once, even if the filter shows only one song.
  An unrelated Job stays untouched. Retry moves those songs out of Needs
  attention while the replacement Job is active.
- [x] Authorized details refresh and copy. Switching from a loaded trace to
  a different Job that later returns unavailable exposes no old trace. Closing
  details restores focus with or without the opening row.
- [x] **Choose parts later** leads to Find, where the Account can reopen its
  saved lookup and confirm parts through the existing picker. Storage shows
  only the permitted actions and measurements.
- [x] Desktop and phone flows are keyboard-usable, and new visible copy is
  available in English and Simplified Chinese.

Use Vitest around routes and views with the existing fetch fakes. Add a
focused headless Playwright case for switching sections and returning from
details on a phone. Keep the full suites on pull-request CI.

## Out of scope

Search by keyword at a provider needs a provider and privacy design. History
needs a download-specific paged read with a stated retention scope. Removing
selected saved copies needs a separate, reviewed design for eligibility,
confirmation, and playback safety. Do not show empty controls for any of these
capabilities in this component.
