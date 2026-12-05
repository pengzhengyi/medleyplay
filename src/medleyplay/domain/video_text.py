"""Reads a video's title and description for a song's details and a song list.

A title gives the song's title and artist, or an album's name; the description or
the chapters give the songs inside a long file:

```text
title        【无损音质】ハチ 全专《Bremen》
description  00:00 アイネクライネ
             04:12 ゴーゴー幽霊船 - ハチ
             1:02:03 Last

album Bremen by ハチ, with 3 songs starting at 0 s, 252 s, and 3,723 s
```

The reading is a guess from free text, so it never raises: what it cannot read is
left out.
"""

import itertools
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace
from typing import Final

from medleyplay.domain.details import Field, Value, Values, found_value
from medleyplay.domain.errors import InvalidInputError
from medleyplay.domain.song_list_fields import (
    TIME_PATTERN,
    DelimitedLine,
    FieldProblem,
    SongField,
    SongRole,
    SourceSpan,
    milliseconds,
)

MAX_SONGS: Final = 300
MIN_SONGS: Final = 2
MIN_SONG_MS: Final = 1_000
ALBUM_SONGS: Final = 3
"""A song list this long makes the video an album."""
MAX_LINE: Final = 2_000
"""A line longer than this is no song's, however it starts."""

_TAG: Final = re.compile(r"【[^】]*】|\[[^\]]*\]")
_QUOTED: Final = re.compile(r"[《「『]([^》」』]*)[》」』]")
_QUOTING_MARKS: Final = re.compile(r"[《》「」『』]")
_ALBUM_WORD: Final = re.compile(
    r"全专辑|全专|专辑|合集|アルバム|(?:\bfull\s+)?\balbum\b", re.IGNORECASE
)
# Spaced hyphen, en dash, or em dash; or a full-width hyphen with or without spaces.
_DASH: Final = re.compile(r"\s+[-\u2013\u2014]\s+|\s*\uff0d\s*")
# Spaced slash, or a full-width slash with or without spaces.
_SLASH: Final = re.compile(r"\s+/\s+|\s*\uff0f\s*")
_LEADING_SEPARATOR: Final = re.compile(r"\s*[/\uff0f\-\u2013\u2014\uff0d]")
# A year ending an artist's name, glued to it or after a space behind a non-Latin
# letter: "朴树2003" and "周杰伦 2001", but not "The 1975".
_YEAR_AFTER: Final = re.compile(r"^(.*(?:[^\s\d]|[^\x00-\x7f]\s))((?:19|20)\d{2})$")
# A space, `|`, `/`, hyphens, dashes, and the middle dot, full-width forms included.
_SEPARATORS: Final = " |\uff5c/\uff0f-\u2013\u2014\uff0d\u00b7"

_OPEN: Final = r"[\[(\uff08\u3010]?"
_CLOSE: Final = r"[\])\uff09\u3011]?"
# A time at the start of a line, after an optional number such as `1.` or `01`.
_TIME_FIRST: Final = re.compile(
    rf"^\s*(?:\d{{1,3}}\s*[.)、]?\s+)?{_OPEN}\s*{TIME_PATTERN}\s*{_CLOSE}(.*)$"
)
_TIME_LAST: Final = re.compile(rf"^(.*?)\s*{_OPEN}\s*(?<![\d:]){TIME_PATTERN}\s*{_CLOSE}\s*$")
_LINE_ENDS: Final = "\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029"


@dataclass(frozen=True)
class Chapter:
    """A chapter of a video, as yt-dlp's info.json lists them."""

    start_ms: int
    title: str


@dataclass(frozen=True)
class VideoText:
    """What a video says about itself."""

    title: str
    description: str = ""
    chapters: tuple[Chapter, ...] = ()


@dataclass(frozen=True)
class Song:
    """One song of a song list: where it starts, its title, and maybe its artist."""

    start_ms: int
    title: str
    artist: str = ""


@dataclass(frozen=True)
class Reading:
    """What a video's text says."""

    values: Values
    """The title, artist, album, album artist, and year found, each as `found_value` keeps it."""
    songs: tuple[Song, ...]
    """A checked song list, or `()` when none is found."""
    album: bool
    """Whether the video is an album rather than one song."""


def read_video(text: VideoText) -> Reading:
    """Return what `text` says about its song or album, and its song list.

    "【初音ミク】メルト / ryo(supercell)【MV】" has the title "メルト" and the artist
    "ryo(supercell)". Chapters make the song list when there are two or more;
    otherwise the description's timestamped lines do.
    """
    songs = _songs_of(text)
    name, named, album_word = _read_title(text.title)
    artist, year = year_after(named)
    album = album_word or len(songs) >= ALBUM_SONGS
    return Reading(_values(name, artist, year, album=album), songs, album)


def read_song_list(text: str) -> tuple[Song, ...]:
    """Return the songs of a pasted list, one a line, or raise `InvalidInputError`.

    ```text
    00:00 Intro
    1. 03:12 Night Drive - Blue Room
    Blue Room 1:07:40
    ```

    A delimited line can identify its fields explicitly, for example
    `artist: Blue Room | 3:12 | title: Night Drive`.
    """
    songs: list[Song] = []
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        read = _read_song_line(line)
        if read.song is None:
            problem = read.problems[0].message
            message = f"Line {number}: {problem}"
            raise InvalidInputError(message)
        songs.append(read.song)
    check_songs(songs)
    return tuple(songs)


@dataclass(frozen=True)
class LineProblem:
    """Why a line of a pasted list is no song, or with `line` `None`, why the list isn't one."""

    line: int | None
    message: str
    span: SourceSpan | None = None


@dataclass(frozen=True)
class ListCheck:
    """What a pasted list says: the songs its lines name, and every problem with it."""

    songs: tuple[Song, ...]
    problems: tuple[LineProblem, ...]
    fields: tuple[SongField, ...] = ()


def check_song_list(text: str, *, length_ms: int | None = None) -> ListCheck:
    """Return the songs of a list as it is typed, with every problem it has by line.

    ```text
    00:00 Intro
    Night Drive          line 2 has no time
    03:00 Blue Room
    02:00 Encore         line 4 starts before the song above
    ```

    It has no problem exactly when `read_song_list` reads it, and then the same songs,
    unless a song starts at or after `length_ms`, where a file that long ends.
    """
    songs: list[Song] = []
    problems: list[LineProblem] = []
    fields: list[SongField] = []
    offset = 0
    for number, raw in enumerate(text.splitlines(keepends=True), start=1):
        start, offset = offset, offset + len(raw)
        line = raw.rstrip(_LINE_ENDS)
        if not line.strip():
            continue
        read = _read_song_line(line)
        fields.extend(replace(field, span=field.span.shifted(start)) for field in read.fields)
        song = read.song
        if song is None:
            problems.extend(
                LineProblem(number, problem.message, problem.span.shifted(start))
                for problem in read.problems
            )
            continue
        before = songs[-1] if songs else None
        time = next(field.span for field in read.fields if field.role is SongRole.TIME)
        problems.extend(
            LineProblem(number, message, time.shifted(start))
            for message in _start_problems(song, before, length_ms)
        )
        songs.append(song)
    if len(songs) < MIN_SONGS:
        problems.append(LineProblem(None, f"A song list has at least {MIN_SONGS} songs."))
    elif len(songs) > MAX_SONGS:
        problems.append(LineProblem(None, f"A song list has at most {MAX_SONGS} songs."))
    return ListCheck(tuple(songs), tuple(problems), tuple(fields))


@dataclass(frozen=True)
class _SongLine:
    song: Song | None
    fields: tuple[SongField, ...] = ()
    problems: tuple[FieldProblem, ...] = ()


def _read_song_line(line: str) -> _SongLine:
    span = SourceSpan(0, len(line))
    if len(line) > MAX_LINE:
        return _SongLine(None, problems=(FieldProblem("This line is too long for a song.", span),))
    delimited = DelimitedLine.scan(line) if "|" in line or "\t" in line else None
    if delimited is not None and delimited.explicit:
        return _delimited_song(delimited, span)
    legacy = _legacy_song_line(line, span)
    if legacy.song is None and delimited is not None and delimited.recognizable:
        return _delimited_song(delimited, span)
    return legacy


def _delimited_song(line: DelimitedLine, span: SourceSpan) -> _SongLine:
    read = line.read(span)
    if read.problems:
        return _SongLine(None, read.fields, read.problems)
    title = found_value(Field.TITLE, read.title)
    if not isinstance(title, str):
        target = next((field.span for field in read.fields if field.role is SongRole.TITLE), span)
        return _SongLine(None, read.fields, (FieldProblem("This line has no title.", target),))
    assert read.start_ms is not None  # noqa: S101  # nosec B101 -- no reported problem implies a time
    artist = found_value(Field.ARTIST, read.artist)
    return _SongLine(
        Song(read.start_ms, title, artist if isinstance(artist, str) else ""), read.fields
    )


def _legacy_song_line(raw: str, span: SourceSpan) -> _SongLine:
    words: list[str] = []
    offsets: list[int] = []
    for word in re.finditer(r"\S+", raw):
        if words:
            offsets.append(word.start() - 1)
        words.append(word[0])
        offsets.extend(range(word.start(), word.end()))
    text = " ".join(words)
    timed = _timed_parts(text)
    if timed is None:
        return _SongLine(
            None, problems=(FieldProblem("This line has no time, such as 3:12.", span),)
        )

    def field(role: SongRole, part: SourceSpan) -> SongField:
        return SongField(role, SourceSpan(offsets[part.start], offsets[part.end - 1] + 1))

    time = field(SongRole.TIME, timed.time)
    song = _song(timed.start_ms, text[timed.rest.start : timed.rest.end])
    if song is None:
        return _SongLine(None, (time,), (FieldProblem("This line has no title.", span),))
    title, artist = _legacy_name_spans(text, timed.rest)
    fields = [time, field(SongRole.TITLE, title)]
    if artist is not None:
        fields.append(field(SongRole.ARTIST, artist))
    return _SongLine(song, tuple(sorted(fields, key=lambda part: part.span.start)))


def _legacy_name_spans(text: str, span: SourceSpan) -> tuple[SourceSpan, SourceSpan | None]:
    whole = _trim_span(text, span)
    divider = _DASH.search(text, whole.start, whole.end)
    if divider is not None:
        title = _trim_span(text, SourceSpan(whole.start, divider.start()))
        artist = _trim_span(text, SourceSpan(divider.end(), whole.end))
        if title.start < title.end and artist.start < artist.end:
            return title, artist
    return whole, None


def _trim_span(text: str, span: SourceSpan) -> SourceSpan:
    fragment = text[span.start : span.end]
    stripped = fragment.lstrip(_SEPARATORS)
    start = span.end - len(stripped)
    return SourceSpan(start, start + len(stripped.rstrip(_SEPARATORS)))


def _start_problems(song: Song, before: Song | None, length_ms: int | None) -> list[str]:
    """Return what is wrong with where `song` starts, after `before`, in a file `length_ms` long."""
    problems: list[str] = []
    if before is not None and song.start_ms < before.start_ms:
        problems.append("This starts before the song above.")
    elif before is not None and song.start_ms - before.start_ms < MIN_SONG_MS:
        problems.append("This starts less than a second after the song above.")
    if length_ms is not None and song.start_ms >= length_ms:
        problems.append(f"This starts after the file ends, at {_clock(length_ms)}.")
    return problems


def _clock(ms: int) -> str:
    """Return `ms` as a list writes a time: `5:00`, or `1:02:03` from an hour on."""
    hours, rest = divmod(ms // 1_000, 3_600)
    minutes, seconds = divmod(rest, 60)
    return f"{hours}:{minutes:02}:{seconds:02}" if hours else f"{minutes}:{seconds:02}"


def check_songs(songs: Sequence[Song]) -> None:
    """Raise `InvalidInputError` unless `songs` is a song list.

    A list has 2 to `MAX_SONGS` songs. Starts rise from 0 or later, each at least a
    second after the one before. Titles and artists are text as `found_value` keeps
    it, and a title is not blank.
    """
    problem = _problem_with(songs)
    if problem is not None:
        raise InvalidInputError(problem)


def _problem_with(songs: Sequence[Song]) -> str | None:
    if len(songs) < MIN_SONGS:
        return f"A song list has at least {MIN_SONGS} songs."
    if len(songs) > MAX_SONGS:
        return f"A song list has at most {MAX_SONGS} songs."
    for number, song in enumerate(songs, start=1):
        if found_value(Field.TITLE, song.title) != song.title:
            return f"The title of song {number} is blank, untrimmed, or too long."
        if (found_value(Field.ARTIST, song.artist) or "") != song.artist:
            return f"The artist of song {number} is untrimmed or too long."
    return _problem_with_starts(songs)


def _problem_with_starts(songs: Sequence[Song]) -> str | None:
    if songs[0].start_ms < 0:
        return "The first song starts from 0 or later."
    for number, (before, after) in enumerate(itertools.pairwise(songs), start=2):
        if after.start_ms - before.start_ms < MIN_SONG_MS:
            return f"Starts rise at least a second a song; song {number} breaks that."
    return None


def _songs_of(text: VideoText) -> tuple[Song, ...]:
    if len(text.chapters) >= MIN_SONGS:
        timed: Iterable[tuple[int, str] | None] = (
            (chapter.start_ms, chapter.title)
            for chapter in text.chapters
            if len(chapter.title) <= MAX_LINE
        )
    else:
        timed = (_timed(line) for line in text.description.splitlines())
    songs = tuple(song for item in timed if item is not None and (song := _song(*item)) is not None)
    return songs if _problem_with(songs) is None else ()


def _timed(raw: str) -> tuple[int, str] | None:
    """Return a line's start in milliseconds and the rest of it, or `None` with no time."""
    if len(raw) > MAX_LINE:
        return None
    # One space between words keeps the patterns' optional spaces from trying every
    # split of a long run of padding.
    line = " ".join(raw.split())
    timed = _timed_parts(line)
    if timed is None:
        return None
    return timed.start_ms, line[timed.rest.start : timed.rest.end]


@dataclass(frozen=True)
class _Timed:
    start_ms: int
    time: SourceSpan
    rest: SourceSpan


def _timed_parts(line: str) -> _Timed | None:
    for pattern, first, rest in ((_TIME_FIRST, 1, 4), (_TIME_LAST, 2, 1)):
        match = pattern.match(line)
        if (
            match is not None
            and (start := milliseconds(*match.group(first, first + 1, first + 2))) is not None
        ):
            begin = match.start(first if match[first] is not None else first + 1)
            return _Timed(
                start, SourceSpan(begin, match.end(first + 2)), SourceSpan(*match.span(rest))
            )
    return None


def _song(start_ms: int, text: str) -> Song | None:
    """Return the song a `title - artist` text names, or `None` when it has no title."""
    title, artist = _split_at(_DASH, _tidy(text))
    kept_title = found_value(Field.TITLE, title)
    if not isinstance(kept_title, str):
        return None
    kept_artist = found_value(Field.ARTIST, artist)
    return Song(start_ms, kept_title, kept_artist if isinstance(kept_artist, str) else "")


def _read_title(raw: str) -> tuple[str, str, bool]:
    """Return a title's name, its artist, and whether it says it is an album."""
    album_word = _ALBUM_WORD.search(raw) is not None
    text = _tidy(_TAG.sub(" ", raw))
    quoted = _QUOTED.search(text)
    if quoted is not None:
        # The artist comes before the name, or after it behind a dash or slash: the
        # words in "「メルト」を歌ってみた" ("I tried singing Melt") are no artist.
        before, after = text[: quoted.start()], text[quoted.end() :]
        if not _tidy(_ALBUM_WORD.sub(" ", before)) and _LEADING_SEPARATOR.match(after):
            before = after
        artist = _tidy(_QUOTING_MARKS.sub(" ", _ALBUM_WORD.sub(" ", before)))
        return _tidy(quoted.group(1)), artist, album_word
    text = _tidy(_ALBUM_WORD.sub(" ", text))
    artist, title = _split_at(_DASH, text)
    if not title:
        title, artist = _split_at(_SLASH, text)
    return title, artist, album_word


def year_after(artist: str) -> tuple[str, int | None]:
    """Return an artist's name without a year ending it, and that year, if any."""
    found = _YEAR_AFTER.match(artist)
    if found is None:
        return artist, None
    return _tidy(found.group(1)), int(found.group(2))


def _split_at(separator: re.Pattern[str], text: str) -> tuple[str, str]:
    """Return the text before and after the first `separator`; the whole text and "" if none."""
    found = separator.search(text)
    if found is None:
        return text, ""
    before, after = _tidy(text[: found.start()]), _tidy(text[found.end() :])
    return (before, after) if before and after else (_tidy(text), "")


def _tidy(text: str) -> str:
    """Return `text` with whitespace collapsed and separators removed from its ends."""
    return " ".join(text.split()).strip(_SEPARATORS)


def _values(name: str, artist: str, year: int | None, *, album: bool) -> Values:
    wanted: dict[Field, Value] = {Field.TITLE: name, Field.ARTIST: artist}
    if album:
        wanted |= {Field.ALBUM: name, Field.ALBUM_ARTIST: artist}
    if year is not None:
        wanted[Field.YEAR] = year
    values: dict[Field, Value] = {}
    for field, value in wanted.items():
        kept = found_value(field, value)
        if kept is not None:
            values[field] = kept
    return values
