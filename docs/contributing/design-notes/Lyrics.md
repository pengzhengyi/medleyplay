# Lyrics

> [!NOTE]
> **Status: built.** Lyrics are kept per song and source, read from the
> files, looked up on LRCLIB as songs come up, read and written through the API, and
> shown while a song plays, and edited and synced in Edit details, as this note
> says, and looked up on NetEase Cloud Music once the household turns it on.

## Contents

- [What it offers](#what-it-offers)
- [Lyrics availability](#lyrics-availability)
- [Where lyrics come from](#where-lyrics-come-from)
- [Reading lyrics](#reading-lyrics)
- [Lyrics from the files](#lyrics-from-the-files)
- [Looking lyrics up on LRCLIB](#looking-lyrics-up-on-lrclib)
- [Looking lyrics up on NetEase](#looking-lyrics-up-on-netease)
- [Suggesting lyrics that nearly match](#suggesting-lyrics-that-nearly-match)
- [Finding lyrics by hand](#finding-lyrics-by-hand)
  - [Auto-Match from the album page](#auto-match-from-the-album-page)
  - [Auto-Match from the artist page](#auto-match-from-the-artist-page)
- [What the API shows](#what-the-api-shows)
- [Showing them](#showing-them)
- [Editing them](#editing-them)
- [Testing](#testing)

## What it offers

The words of the song playing, timed line by line where a source times them, as
Apple Music shows them: beside the cover in Now Playing, the line sung now under
the title in the player, and a button that shows or hides them. An AI model is
never a source of lyrics: it would make them up.

## Lyrics availability

> [!NOTE]
> **Implemented.** A quotation-mark superscript
> marks songs with usable lyrics and albums whose every song has usable lyrics.

- **One meaning:** the badge means lyrics are available to read, not that a search
  finished or that the household wrote them. It is separate from the Songs
  editor's manual-selection border.
- **One source of truth:** a derived `has_lyrics` boolean accompanies each Track
  in the catalog API. Select the first non-dismissed source in display priority
  before checking its text. An instrumental household answer therefore hides
  readable lyrics from a lower-priority source. Unconfirmed suggestions,
  instrumental answers, and text without readable lines do not qualify; neither
  do search candidates and unsaved AI picks. Invalid winning text marks only its
  Track unavailable; it does not fail the catalog or select another source.
  Fetch only the selected sources' text in bounded batches for the relevant
  Tracks. No provider is contacted and no new stored state is needed.
- **Albums require complete membership:** an album file needs a known, nonempty
  song list and lyrics for every child. Its own whole-file lyrics do not stand
  for its children's lyrics. A named album grouped from separate Tracks uses its
  complete Library membership, not the filtered list or the songs left in Up next.
  Empty or unknown album membership is not complete.
- **One visual vocabulary:** a small quotation-mark badge sits at the top right
  of the small music-note or record kind indicator, never on artwork. A view with
  only a cover adds the same compact kind indicator beside its title. Existing
  indicators are reused, with their settled or guessed glyph intact. Shared
  rendering covers song lists, Up next, album pages, and other song or album
  representations, including previews. Now Playing keeps each song and album
  mark beside its name whether the cover is visible or replaced by lyrics on a
  phone. Artist icons and artwork are unchanged.
- **Accessible and quiet:** the existing accent palette supplies contrast in
  light and dark themes. The badge does not animate or add a new action. Its
  containing indicator combines its kind with "Lyrics available" or "All songs
  have lyrics" in the device's language for assistive technology and on hover,
  without changing play or menu behavior.
- **Current after changes:** saving, removing, scanning, and matching lyrics
  invalidate cached catalog answers. Existing change events also tell each open
  Library to reread Tracks: cache invalidation alone does not refresh a page.
  Manual lyric changes send `tracks`; Songs Save sends `lyrics-saved`. Both
  trigger a catalog reread. Completed scans, enrichment, and automatic choices
  refresh the catalog through their Job events. A reconnect rereads it.
  Availability is read in batches, not one request or query per visible icon.

**Cold-catalog assembly:** reuse an immutable Track when its
derived availability flag already has the right value; create a replacement
only when the flag changes. Source selection, parsing, album completeness,
and cache invalidation stay unchanged. Tests cover both flag values, transitions,
and preservation of the input. The paired local comparison checks complete
catalog responses with no, sparse, and dense lyrics, plus cached, conditional,
and single-Track reads. At 9,600 Tracks without lyrics, cold responses save
a paired median 312 ms, or 18.8%, with every pair faster. Dense-lyrics
responses need replacements and show no dependable gain. All controls stay
within the rejection limit of regressions exceeding both 10% and 5 ms.
These are synthetic API measurements, not production latency claims.

Tests cover source priority, absent text and timestamp-only LRC, unsaved matches,
album membership and filtering, save/remove refreshes on another open page
without reconnecting, and representative layouts at phone and desktop widths
in both themes. Browser tests use synthetic data.

## Where lyrics come from

Each source's lyrics are kept apart (`track_lyrics`, one row per song and source),
as the source gave them, and the first held shows:

| Source | Origin | State |
| --- | --- | --- |
| What the household entered | `household` | Built |
| A `.lrc` file beside the audio, named as it is | `sidecar` | Built |
| The audio's tags (ID3 USLT or SYLT, Vorbis LYRICS, MP4 ©lyr) | `tag` | Built |
| LRCLIB, an open lyrics database | `lrclib` | Built |
| NetEase Cloud Music, once turned on, for a song LRCLIB lacks | `netease` | Built |
| The nearest song LRCLIB has, suggested, for a song no site has | `suggested` | Built |

- **Instrumental is an answer:** a source may say a song has no lyrics, which shows
  as such and is kept as lyrics are.
- **Lyrics of the household's or its files' are never replaced** by lyrics looked up,
  and such a song is never looked up.

## Reading lyrics

Lyrics are read when shown, so a better reading needs no lookup again. Text with a
timed line is LRC; any other is plain lyrics, shown as written.

```text
[ti:Melt]                         a tag about the song, not a line
[offset:+500]                     every line half a second earlier
[00:12.34]朝目が覚めて               a line, and the time it is sung
[00:12.34]Waking up               the same time again: its translation
[00:30.00][01:30.00]Chorus        a line sung at each time
[01:00.00]<01:00.00>Hello <01:00.50>world   each word at its own time
```

- **Lines are in time order,** an empty one being a pause in the singing.
- **At most** 65,536 characters and 2,000 timed lines in an editor draft.

## Lyrics from the files

A Library scan reads both, and keeps them apart, so removing one leaves the other.

- **The tags:** the tag reader returns a file's lyrics with its other tags. Of
  several entries, as an MP3 may hold, the first timed one is read, else the first;
  an ID3 `SYLT` frame comes as LRC. Lyrics longer than 64 KiB are left unread.
  Tags read again without lyrics drop the `tag` lyrics.
- **The `.lrc` beside the audio,** named as it is, in any case (`Melt.LRC` beside
  `Melt.mp3`): read when new or changed, or by a full scan, as the `.info.json` is,
  its stamp kept in the Source's details (`lrc`). It is read as UTF-8, with or
  without a byte order mark, as UTF-16 with one, and otherwise as GB18030, which many
  Chinese `.lrc` files are written in. One that can't be read as lyrics keeps the
  lyrics read before and notes why (`lrc_error`); one that can't be opened is read
  again next scan; one removed takes its lyrics with it.
- **Every file is read once more:** the reader's version is 4, so the first scan
  after this reads each file's tags again.
- **A song inside a longer file** has none of its file's lyrics: the file's are the
  whole album's.

## Looking lyrics up on LRCLIB

- **An enricher, `lyrics`,** in the plugin `lyrics`, so it shares the enrichers'
  lanes, modes, refusal stop, and Settings ([Track details](Track%20details.md#enrichers)).
  It answers lyrics rather than details: it records no values.
- **Asked as songs come up by default:** the song playing and the one after it, as
  the web client's look-ahead asks every enricher set to *Next to play*, so the song
  playing has its lyrics and the next one has them ready. *Manually* is the other
  way; *All missing* is not offered, as it would ask a free service about the whole
  Library. The plugin is on unless the config turns it off, as an open API's is.
- **What is asked:** a song's title, artist, album, and length, without its file's
  name, as MusicBrainz is. A song inside a longer file is asked about itself, by its
  own title and length; a whole album is not asked about.
- **How LRCLIB is asked:** `GET /api/get` with the title, artist, album, and length
  in seconds, which LRCLIB matches within two seconds; a song it doesn't find so is
  searched for (`/api/search`) by title and artist, the first result within two
  seconds of its length taken. A song of no known length is searched for, and the
  first result with its exact title and artist taken. Timed lyrics are taken over
  plain ones.
- **Politely:** one request at a time, half a second apart, a User-Agent naming
  medleyplay and where to reach it, a timeout on each. A 429 or 503 is waited out as
  `Retry-After` says, with up to 30% more, three times at most; a 403 is a refusal,
  which stops the enricher until an admin resets it; any other answer it can't use is
  invalid.
- **Asked again:** a song LRCLIB didn't know, a month later, or at once when its
  title, artist, album, or length changes; one whose lyrics were found, only when
  someone asks again.

## Looking lyrics up on NetEase

- **Off until an admin turns it on:** Settings → Lyrics → *Also look on NetEase Cloud
  Music* saves `lyrics_sites: ["netease"]` in the household's settings. The `lyrics`
  enricher then asks NetEase for a song LRCLIB has no lyrics for, in the same Job; a
  refusal or failure from LRCLIB answers without asking NetEase.
- **Turning it on asks again:** the sites turned on are part of what a song is looked
  up by, so a song LRCLIB didn't know is looked up again at once, rather than a month
  later. With none turned on, a song is looked up by what it was before.
- **Only its plain endpoints:** NetEase offers no public API. medleyplay asks
  `GET /api/search/get` by title and artist, then `GET /api/song/lyric` by the id
  found, as itself, with the User-Agent it sends LRCLIB; nothing copies the signing or
  encryption NetEase's own apps use, and no header pretends to be a browser.
- **Which result:** the first with the song's title, compared without case or width,
  within two seconds of its length; of no known length, the first with its title and
  one of its artists.
- **What is kept:** the timed lyrics, a translation NetEase holds after them, each line
  at the time of the line it translates, or that the song is instrumental. Lyrics too
  long with their translation are kept without it.
- **Politely:** one request a second at most, a timeout on each. A 403, or the code
  NetEase answers a request it takes for a bot's, is a refusal, which stops the
  enricher until an admin resets it; a busy answer fails the lookup without asking
  again.

## Suggesting lyrics that nearly match

A video's song is often on LRCLIB under a slightly different title or length, and so
matches nothing. While `suggest_lyrics` is on (the default; Settings → Lyrics turns it
off), such a song is shown the lyrics of the nearest song LRCLIB has, as a suggestion:

- **Nearest:** LRCLIB is searched again by the song's own title, read out of the
  video's (`plugins/lyrics/nearest.py`). A song found is near when its title is the
  same, words in brackets aside, and it is within 8 s of the length, or within 2 s
  when by another artist. The artist's own come first, then the exact title, then the
  closest length.
- **Kept apart:** the suggestion is kept under `suggested`, last of the origins, so
  any other source's lyrics show before it. A suggestion counts as lyrics found online,
  so the song is looked up again only when someone asks.
- **Saved or dismissed:** Now Playing's big picture shows a bar tagged *Found on the
  web*, with *Save*, which keeps the text as the household's, and *Dismiss*. A
  dismissed suggestion is kept, marked `dismissed`, so the same lyrics suggested again
  stay dismissed; others are shown. The song's own lyrics, once found, replace the
  suggestion, as the household's do.
- **Asked again on turning it on:** the flag is part of the subject a song's lyrics are
  looked up by, so turning suggestions on asks the songs with none again.

## Finding lyrics by hand

A lookup takes the one song a site matches to the file's title, artist, and length.
When it finds none, or the wrong one, as for a video whose title is not the song's,
the household looks for the lyrics itself, by a title and artist of its own.

- **The plugin's lyrics finder** (`lyrics_finder`) answers the songs each site finds
  of a title and artist, each with its lyrics: LRCLIB's search, at most five, then
  NetEase's first three, each asked for its lyrics, once the household turned NetEase
  on. Each site's songs come closest in length to the file first; a song with no
  lyrics, and not instrumental, isn't offered. A site refusing is said so, and what
  was found before it is kept.
- **Finding is a Job** in the lyrics enricher's lane, so it keeps the same pace with
  the lookups. What it finds is kept for the song, with what was asked, and finding
  again replaces it. In the lyrics editor, nothing changes the song's lyrics until
  the household uses one and saves.
- **The song in the Library** shows its album and length, when known, above the
  results for comparison. Changing the search words does not change this reference.
- **Match lyrics…** in a song's More actions menu opens the lyrics editor on
  Find. If a split album is playing as one file, the player menu matches the
  song playing now. **Search directly** uses the opening click to start a search
  if none is already recorded; **Ask before searching** waits for confirmation.
  The editor uses existing results and asks for an AI pick only when the server
  says it can. Using a result fills the draft; **Save lyrics** records it.
- **An AI model's pick.** With an AI set up and the `ai-details` plugin on, the
  editor asks once the songs are found: a Job in the AI's lane shows a model the
  song's title, artist, album, and length, and each song found as a letter with its
  site, title, artist, album, length, and kind, never its lyrics. The model answers
  with one letter, or none, and why. The pick is marked *AI pick*, why in its tooltip,
  while those are the songs found; finding again drops it.
- **Auto-Match lyrics in Songs** submits the saved songs whose rows have not
  changed. In Settings → Lyrics, each Account can choose **Ask before searching**
  (the default) or **Search directly**, for both album Auto-Match and the song
  menu. Opening Songs never starts a search.
  With **Search directly**, one click finds candidates, asks AI to choose, and
  keeps the progress and picks. Once submitted, Auto-Match runs even when Songs
  or the browser is closed; it does not save unsaved song-list edits.
- **The default choice prompt** looks for the same recording and exact or close
  duration, then favors timed lyrics in the original sung language. When that
  language differs from the interface language at the start of Auto-Match, it
  prefers an existing translation paired with the original, provided the recording
  and timing fit just as well. The server sends only recognizable language hints,
  not the lyrics. Unknown languages do not earn a translation preference, and
  Auto-Match never generates a translation.
- **Ambiguous recordings stay unmatched.** When two candidates have the same
  recording details, a pick is ready only if it can be identified on its own and
  is the only one with the preferred paired translation. Conflicting versions,
  uncertain original languages, or paired text of unknown language leave the
  match unresolved.
- **A clear pick is ready to save, not playable lyrics.** The Lyrics button
  opens the song's editor for review. The count above **Save** covers ready
  picks for songs the submitted list keeps unchanged, including both ends of
  each song. Unfinished or unmatched songs are not included. Saving, removing,
  or dismissing lyrics, or starting a new search, invalidates a pending pick.
- **Songs → Save confirms all unchanged ready picks.** Opening each song's lyrics
  or pressing **Use** for each pick is not required. The same transaction writes
  the song list and the exact picks the editor confirmed, under the sites' names.
  It checks song identity, timing, album, search, choice, enabled site, and the
  absence of any lyrics record before and after applying the list. A stale
  pick refuses the save without changing any songs or lyrics. Saving a ready
  pick works Offline and does not call the finder or AI again.
- **Jobs keep the work.** Auto-Match uses the same finder and chooser in their
  existing [lanes](Jobs.md#job-kinds-and-programs). A second request reuses a
  compatible active match for the song only when the interface language agrees.
  It never takes over a manual lookup.
  Finding commits the candidates and queues the choice together. Choosing
  records the pick with its choice Job, without writing lyrics. Network work
  waits while Offline. A [restart](Jobs.md#recovery-after-a-restart) can repeat an interrupted
  stage but does not repeat one that committed. To try a finished match again,
  use the song's lyrics editor, or start Auto-Match from its Songs editor.
- **Match feedback** stays with each saved song and returns when Songs reopens.
  Its Lyrics button uses the same quotation-mark glyph as the availability badge,
  with the match state distinguished by its fill and border. An arc rotates around
  the quotation while searching and stays still under reduced motion. The icon
  fills partway while checking the AI pick or waiting.
  A ready pick has a colored outline and a saved pick has a filled icon.
  Manually saved lyrics show a solid border around the regular icon, replacing
  any older match status. A skipped or failed match has a dashed outline.
  The tooltip and screen reader report the state. A skip from the latest
  request stays visible in Songs until a
  newer Job replaces it. Now Playing and the open lyrics editor read the song's lyrics again
  after a save or reconnect. A refresh does not replace a draft in the editor.
- **Playback lookups wait for active Auto-Match.** When it ends, a deferred
  lookup can try again if the song is still coming up and eligible. An unsaved
  pick does not count as a song's lyrics.

### Auto-Match from the album page

> [!NOTE]
> **Implemented.** The album page matches and saves lyrics without editing a song list.

Select **Auto-Match lyrics** beside **Edit details** to open **Match lyrics**
in the Songs window. This view does not edit the album's song list.
**Search directly** uses that opening click to start once;
**Ask before searching** requires **Start matching**. A status refresh or pick
review never submits work. Leaving before submission cancels the start. Jobs
the server already accepted continue after the dialog closes.

The server checks the account and compares the displayed song IDs with the
album's complete Library membership before accepting work. Separate files and
saved split songs can match. Whole album files and dismissed downloads hidden
from the Library cannot. An album with no saved songs must be split first.
New searches have the same batch limit as in Songs. That limit does not hide
or cap ready picks at save. A compatible active match is reused, and a
finished miss is not retried. Existing lyrics and dismissed suggestions are kept.

The Lyrics button for a ready pick reads that exact choice and lets the listener
review the text without starting a search. **Save ready lyrics** checks every
submitted choice before writing any lyrics. The choice must still match the
song's current album, audio source, and metadata. A scan that detects a change
to the audio file, a replaced download, or a moved split boundary invalidates
the pick. Adding an unrelated song does not prevent saving unchanged picks.
Saving works Offline and does not change the album or its list. Older split
picks that did not record the source stay available in Songs; the album dialog
does not retry them.

### Auto-Match from the artist page

> [!NOTE]
> **Implemented.** The artist page matches lyrics for one Library artist.

**Auto-Match lyrics** beside **Edit details** reads the artist's saved songs
from the server, without contacting lyrics sites or AI. It counts a
collaboration once and includes saved split songs. The roster follows performer
credits by Library artist ID, not names or album artist credits. Whole album
files and dismissed downloads do not appear.

**Start matching** is always required, even when **Search directly** is on. The
server checks the account, consent, and exact roster in the transaction that
queues the jobs. For more than 300 songs, start matching by album instead.
Ready picks remain available even if the roster grows past that limit.

Jobs are shared by song, so the artist dialog never starts duplicate work to
get its own pick. It reviews and saves only picks started for this Library
artist. Before saving, it checks that the song still belongs to the artist,
has the same audio, and has no lyrics. A song moved to another namesake does
not take the pick into that artist's dialog. Song editing and album review
remain available outside the artist dialog.

## What the API shows

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/tracks/{id}/lyrics` | Signed in | The lyrics the song shows: where they came from, whether timed or instrumental, each line with its time, translation, and timed words, or the plain text, and the text as the source gave it, to edit; `null` for none |
| `PUT /api/tracks/{id}/lyrics` | Signed in | The household's lyrics, `{text}` (LRC or plain) or `{instrumental: true}`; 422 for empty text |
| `DELETE /api/tracks/{id}/lyrics` | Signed in | Drops the household's, answering what shows now |
| `POST /api/enrichers/lyrics/tracks/{id}` | Signed in | Looks the song up now; `?again` for one found before |
| `POST /api/tracks/{id}/lyrics/find` | Signed in | Finds the songs titled `{title, artist}` on the lyrics sites, for the song; 202, 409 while the lyrics plugin is off |
| `GET /api/tracks/{id}/lyrics/found` | Signed in | What was last found: the title and artist asked, each song found with its site, album, length, and lyrics, an AI model's pick and why, whether either is being asked, why either failed, and whether a model may be asked |
| `POST /api/tracks/{id}/lyrics/choose` | Signed in | Asks an AI model which song found is the song; 202, 409 with no songs found, no model set up, or the `ai-details` plugin off |
| `POST /api/tracks/{id}/songs/lyrics-match` | Signed in | Starts Auto-Match for saved rows, using `Accept-Language: en` or `zh-Hans` when sent; 202 with a Job ID or an optional previous Job ID and a skip reason per song |
| `GET /api/tracks/{id}/songs/lyrics-match` | Signed in | Reads manual lyrics selections and the latest Auto-Match for other songs in this album; failure details show only to the requester or an admin |
| `PUT /api/tracks/{id}/songs` | Signed in | Saves the song list and any exact ready picks named by `lyric_picks`, in one transaction; 409 if a named pick is stale |
| `GET /api/albums/lyrics-match` | Signed in | Reads Auto-Match outcomes for the album named by the `album` and `artist` query parameters |
| `POST /api/albums/lyrics-match` | Signed in | Starts missing lyrics for the displayed `account_id` and roster in `songs`; `confirmed: false` requires the account's Search directly preference |
| `GET /api/albums/lyrics-match/picks/{id}` | Signed in | Reads one pending choice in that album without asking the finder or chooser |
| `PUT /api/albums/lyrics-match` | Signed in | Saves the exact choice Job IDs in `picks`, all together; 409 if a pick or its song is stale |
| `GET /api/artists/{artist_id}/lyrics-match` | Signed in | Reads the artist's saved performer `songs` and their Auto-Match `matches` |
| `POST /api/artists/{artist_id}/lyrics-match` | Signed in | Starts missing lyrics for the verified `account_id` and `songs`; requires `confirmed: true` |
| `GET /api/artists/{artist_id}/lyrics-match/picks/{id}` | Signed in | Reads one pending pick started for this artist, if the song still belongs to the artist |
| `PUT /api/artists/{artist_id}/lyrics-match` | Signed in | Saves these exact `picks` together; 409 if any pick is out of scope or stale |
| `POST /api/tracks/{id}/lyrics/match/find` | Signed in | Starts only the search stage for a saved song, without automatic saving |
| `POST /api/tracks/{id}/lyrics/match/choose` | Signed in | Requests a pick for that search if it is still current |
| `POST /api/tracks/{id}/lyrics/match/apply` | Signed in | Saves that pick for an unchanged song with no lyrics |
| `PUT /api/settings` | Admin | `lyrics_sites`, the sites asked after LRCLIB: `[]` or `["netease"]`; left out, they stay as saved |

## Showing them

- **Beside the cover in Now Playing,** in the place Up next takes, which they give
  way to: timed lyrics follow the song, the line sung now large and bright, those
  before and after it dim, each translation small under its line, a pause in the
  singing a small ♪. The line sung now sits a third of the way down, and the list
  scrolls smoothly to it, at once under reduced motion. Scrolling it oneself stops it
  following for four seconds. A line pressed plays from its time.
- **Plain lyrics** read as written; an instrumental says *Instrumental*; a song with
  none says *No lyrics for this song*; nothing shows while they are read.
- **The line sung now in the player,** under the artist, in the accent color;
  nothing between lines or for plain lyrics.
- **The *Lyrics* button** on the right in Now Playing shows or hides both, and this
  browser remembers it; they show until it is pressed. Pressed while Up next is open,
  it shows the lyrics in its place.
- **Which song's:** the song playing, a song of a file playing whole too, whose time
  counts from where the file reaches it; a whole album in one file has none. They are
  read again when a lookup of the song's lyrics finishes.
- **On a phone** the lyrics take the cover's place, as Up next does.

## Editing them

*Lyrics* in a song's Edit details opens the editor in place of the details, as the
songs of a file open; a whole album in one file has none. It starts from the lyrics
the song shows, as their source gave them, and says where they came from.

- **As text:** LRC or plain, typed or pasted. The *Instrumental* guitar button
  at the left below the Text field marks a song as having no lyrics. Turning
  it off before saving restores editing of the draft.
- **Converting Chinese script:** The
  [Chinese script preference](Web%20client.md#input-and-language-settings)
  offers a conversion button below the Text field when the draft would change.
  The browser loads the requested OpenCC converter only when needed. It changes
  the script without replacing regional words and keeps LRC metadata, timing,
  line breaks, and text limits. It skips lines with kana or Hangul and leaves a
  phrase alone if its word timestamps hide the context needed to convert it.
  *Undo conversion* restores the exact draft until another edit or save.
- **Synced to the song:** each line a row, its time beside it. The song plays from
  its start, and Space, or *Stamp*, stamps the next line at the time played, then
  moves on; a line pressed is stamped next. A line's time pressed plays from there,
  and each line, or every line at once, moves a tenth of a second earlier or later.
  Lines not stamped yet are counted, and saved as plain lines. Syncing writes the
  text back as LRC, so the two modes edit the same lyrics.
- **Found:** the songs the sites have of a title and artist, which start as the
  song's own and may be changed. Opened for a song never looked for, it looks at
  once. Each song found shows its site, album, length, whether it is timed, plain,
  or instrumental, and its first two lines; *Use* fills the text with its lyrics,
  saying where they are from until saved. An AI model's pick is tagged *AI pick*.
- **Saving** makes them the household's, which show over every other source's and
  stop the song being looked up; *Remove yours* drops them, showing the next source's
  again, not an earlier saved household version. Either action returns to the
  details and rereads the lyrics shown. A refusal, such as too many lines, shows
  in the editor, which stays open.

## Testing

- **Reading:** LRC with several times on a line, an offset, translations, timed
  words, pauses, plain text, and the limits.
- **From the files:** the tag reader over MP3s holding lyrics, one, several, and too
  many; the scan program over `.lrc` files in UTF-8, GBK, and with a byte order mark,
  in capitals, with no audio, unchanged, changed, and unreadable; and real scans that
  show the tags' lyrics, the `.lrc`'s over them, an `.lrc` added and removed, tags
  that lose their lyrics, and an `.lrc` that can't be read.
- **Which songs are asked about:** a whole album, a song inside a longer file, lyrics
  held, found, or not found, and asking again.
- **Looking up:** real Jobs against the test plugin, which answers by title: lyrics
  timed and plain, an instrumental, nothing, a refusal, and a failure.
- **Finding by hand:** each site's finder over a fake transport (songs closest in
  length first, none without lyrics, at most a few, a refusal), the sites in turn,
  real Jobs that keep and replace what was found, and the editor's *Find*: looking on
  opening only once, looking again by other words, nothing found, a failure, and a
  song used then saved.
- **Converting Chinese script:** tests cover both directions without changing
  names, regional words, or LRC syntax; undo after a saved source refreshes or
  the preference changes; and changes to the draft or preference while the
  converter loads.
- **The AI's pick:** the chooser over a fake model (a letter, none, an unknown
  letter, a refusal), real Jobs that keep the pick and drop it on finding again, and
  the editor asking once, marking the pick, and saying why asking failed.
- **Auto-Match:** fake providers and real Jobs stage a pick without a browser,
  leave misses and ambiguous picks untouched, and keep a queued choice across
  a restart. A manual edit or a changed song prevents a pending save. The web
  client confirms only when asked to, reads outcomes again on reopening, and
  refreshes the playing song's lyrics after a save or reconnect.
- **Showing them:** the line at a time (before the first, at each start, past the
  last), how far into a song of a file playing whole; reading them for the song
  playing and again on a finished lookup; the panel's lines, translation, pause,
  seeking, plain text, instrumental, none, and reading; the player's line; and Now
  Playing's button hiding both, remembered.
- **Editing them:** LRC written from lines, each stamped, moved, or all shifted; the
  editor starting from the lyrics shown, saving text or an instrumental, removing the
  household's, a refusal, stamping with Space and *Stamp* only while the song plays,
  and playing from the start and from a line; Edit details opening it in place and
  going back.
- **LRCLIB:** the client over a fake transport: what is asked, the search when the
  first ask finds nothing, the two-second window, the User-Agent, waiting out 429,
  503 too long, 403, 400, and an answer of another shape. No test contacts LRCLIB.
- **NetEase:** the client over a fake transport: plain GETs naming medleyplay, a
  second apart; the result taken by title and length, or title and artist; none
  found, none held, an instrumental three ways, a translation, lyrics too long with
  it and without it; a refusal by status and by code, busy answers, and answers of
  another shape. NetEase asked only when turned on and LRCLIB has none, and a song
  LRCLIB lacked looked up again at once when it is turned on. No test contacts
  NetEase.
