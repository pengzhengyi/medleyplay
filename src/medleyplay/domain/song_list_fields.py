"""Read delimited song fields while keeping their positions in the typed text."""

import re
from collections import defaultdict
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import Final, Literal

TIME_PATTERN: Final = r"(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?![\d:])"
_TIME: Final = re.compile(TIME_PATTERN)
_TIME_SHAPE_TEXT: Final = r"\d+(?::\d*){1,2}"
_TIME_SHAPE: Final = re.compile(_TIME_SHAPE_TEXT)
_LABEL: Final = re.compile(r"[^\S\t]*((?ai:time|title|artist)):")
_SEPARATOR: Final = re.compile(r"[|\t]")
_QUOTED: Final = re.compile(r'"((?:[^"]|"")*)"')
_CUE_AFTER_QUOTE: Final = re.compile(
    rf"[|\t][^\S\t]*(?:((?ai:time|title|artist)):|{_TIME_SHAPE_TEXT}[^\S\t]*(?=[|\t]|$))"
)


class SongRole(StrEnum):
    """Identify a time, title, or artist in the source line."""

    TIME = "time"
    TITLE = "title"
    ARTIST = "artist"


_TEXT_ROLES: Final = (SongRole.TITLE, SongRole.ARTIST)


@dataclass(frozen=True)
class SourceSpan:
    """Locate text by a half-open range of character offsets."""

    start: int
    end: int

    def shifted(self, offset: int) -> "SourceSpan":
        """Move a line's range into the full source."""
        return SourceSpan(self.start + offset, self.end + offset)


@dataclass(frozen=True)
class SongField:
    """Describe the role of a source range and whether the user labeled it."""

    role: SongRole
    span: SourceSpan
    explicit: bool = False


@dataclass(frozen=True)
class FieldProblem:
    """Explain a problem at the part of the line that caused it."""

    message: str
    span: SourceSpan


@dataclass(frozen=True)
class _Cell:
    text: str
    span: SourceSpan
    label: SongRole | None
    quoted: bool = False
    quote_error: Literal["unclosed", "trailing"] | None = None

    @property
    def time_shaped(self) -> bool:
        return (
            self.label is None and not self.quoted and _TIME_SHAPE.fullmatch(self.text) is not None
        )


@dataclass(frozen=True)
class DelimitedSong:
    """Hold the identified fields and any reasons they cannot form a song."""

    fields: tuple[SongField, ...]
    problems: tuple[FieldProblem, ...]
    start_ms: int | None
    title: str
    artist: str


@dataclass(frozen=True)
class DelimitedLine:
    """Recognize pipe- or tab-separated song fields without reinterpreting a legacy line."""

    _cells: tuple[_Cell, ...]
    _separators: tuple[tuple[str, SourceSpan], ...]
    _malformed_explicit_field: bool

    @classmethod
    def scan(cls, text: str) -> "DelimitedLine":
        """Split `artist: Blue Room | 3:12 | Night Drive`, keeping quoted values whole."""
        cells: list[_Cell] = []
        separators: list[tuple[str, SourceSpan]] = []
        offset = 0
        while True:
            cell, separator = _scan_cell(text, offset)
            cells.append(cell)
            if separator is None:
                malformed_explicit_field = cell.quote_error == "unclosed" and _has_time_cue(
                    text,
                    cells,
                )
                return cls(tuple(cells), tuple(separators), malformed_explicit_field)
            separators.append((separator[0], SourceSpan(*separator.span())))
            offset = separator.end()

    @property
    def explicit(self) -> bool:
        """Whether the line asks for structured reading even if the legacy form is valid."""
        if self._malformed_explicit_field:
            return True
        return bool(self._separators) and (
            any(cell.label is SongRole.TIME for cell in self._cells)
            or (
                any(cell.label is not None for cell in self._cells)
                and any(cell.time_shaped for cell in self._cells)
            )
        )

    @property
    def recognizable(self) -> bool:
        """Whether to try structured reading when there is no valid legacy reading."""
        return bool(self._separators) and any(
            cell.label is not None or cell.time_shaped for cell in self._cells
        )

    def read(self, span: SourceSpan) -> DelimitedSong:
        """Assign only roles that are known and report missing or ambiguous values."""
        grouped, loose, blanks, problems = _group_cells(self._cells)
        problems.extend(_assign_text(grouped, loose))
        problems.extend(_duplicate_problems(grouped))
        problems.extend(self._separator_problems())
        fields = _identified_fields(grouped)
        time = _one(grouped, SongRole.TIME)
        title = _one(grouped, SongRole.TITLE)
        artist = _one(grouped, SongRole.ARTIST)
        start = _read_time(time, problems)
        if not problems:
            if time is None:
                problems.append(FieldProblem("This line has no time, such as 3:12.", span))
            if title is None:
                problems.append(FieldProblem("This line has no title.", span))
        if blanks and not self._omitted_artist(blanks, time, title, artist):
            problems.extend(FieldProblem("Remove this empty field.", cell.span) for cell in blanks)
        return DelimitedSong(
            fields,
            tuple(problems),
            start,
            title.text if title is not None else "",
            artist.text if artist is not None else "",
        )

    def _separator_problems(self) -> list[FieldProblem]:
        if not self._separators:
            return []
        first = self._separators[0][0]
        return [
            FieldProblem("Use pipes or tabs, not both, on this line.", span)
            for kind, span in self._separators
            if kind != first
        ]

    def _omitted_artist(
        self, blanks: list[_Cell], time: _Cell | None, title: _Cell | None, artist: _Cell | None
    ) -> bool:
        return (
            len(blanks) == 1
            and len(self._cells) == len(SongRole)
            and time is not None
            and title is not None
            and artist is None
            and all(kind == "\t" for kind, _ in self._separators)
        )


def _scan_cell(text: str, offset: int) -> tuple[_Cell, re.Match[str] | None]:
    label = _LABEL.match(text, offset)
    role = SongRole(label[1].lower()) if label else None
    start = label.end() if label else offset
    while start < len(text) and text[start] != "\t" and text[start].isspace():
        start += 1
    quoted = text.startswith('"', start)
    quote = _QUOTED.match(text, start) if quoted else None
    if quoted and quote is None:
        return _Cell(
            "", SourceSpan(start, len(text)), role, quoted=True, quote_error="unclosed"
        ), None
    separator = _SEPARATOR.search(text, quote.end() if quote else start)
    end = separator.start() if separator else len(text)
    if quote is not None:
        cell = _Cell(quote[1].replace('""', '"'), SourceSpan(*quote.span()), role, quoted=True)
        if text[quote.end() : end].strip():
            cell = replace(cell, quote_error="trailing", span=SourceSpan(start, end))
        return cell, separator
    unquoted = text[start:end].rstrip()
    return _Cell(unquoted, SourceSpan(start, start + len(unquoted)), role), separator


def _has_time_cue(text: str, cells: list[_Cell]) -> bool:
    broken = cells[-1]
    if any(cell.label is SongRole.TIME for cell in cells):
        return len(cells) > 1 or _SEPARATOR.search(text, broken.span.start) is not None
    labeled_text = any(cell.label is not None for cell in cells)
    standalone_time = any(cell.time_shaped for cell in cells)
    for cue in _CUE_AFTER_QUOTE.finditer(text, broken.span.start):
        if cue[1] is not None:
            if cue[1].lower() == SongRole.TIME:
                return True
            labeled_text = True
        else:
            standalone_time = True
        if labeled_text and standalone_time:
            return True
    return labeled_text and standalone_time


def _group_cells(
    cells: tuple[_Cell, ...],
) -> tuple[dict[SongRole, list[_Cell]], list[_Cell], list[_Cell], list[FieldProblem]]:
    grouped: dict[SongRole, list[_Cell]] = defaultdict(list)
    loose: list[_Cell] = []
    blanks: list[_Cell] = []
    problems: list[FieldProblem] = []
    for cell in cells:
        if cell.quote_error is not None:
            problems.append(
                FieldProblem("Finish the quoted field before the separator.", cell.span)
            )
        elif cell.label is not None:
            grouped[cell.label].append(cell)
        elif cell.time_shaped:
            grouped[SongRole.TIME].append(cell)
        elif cell.text.strip() or cell.quoted:
            loose.append(cell)
        else:
            blanks.append(cell)
    return grouped, loose, blanks, problems


def _assign_text(grouped: dict[SongRole, list[_Cell]], loose: list[_Cell]) -> list[FieldProblem]:
    if not loose:
        return []
    available = [role for role in _TEXT_ROLES if role not in grouped]
    if len(loose) == 1 and available:
        grouped[available[0]].append(loose[0])
        return []
    message = (
        "Label one text field: put title: or artist: before its value."
        if len(loose) == len(available) == len(_TEXT_ROLES)
        else "There are too many text fields. Use one title and at most one artist."
    )
    return [FieldProblem(message, cell.span) for cell in loose]


def _duplicate_problems(grouped: dict[SongRole, list[_Cell]]) -> list[FieldProblem]:
    messages = {
        SongRole.TIME: "This line has more than one time.",
        SongRole.TITLE: "This line has more than one title.",
        SongRole.ARTIST: "This line has more than one artist.",
    }
    return [
        FieldProblem(messages[role], cell.span)
        for role, cells in grouped.items()
        if len(cells) > 1
        for cell in cells
    ]


def _one(grouped: dict[SongRole, list[_Cell]], role: SongRole) -> _Cell | None:
    cells = grouped.get(role, [])
    return cells[0] if len(cells) == 1 else None


def _identified_fields(grouped: dict[SongRole, list[_Cell]]) -> tuple[SongField, ...]:
    return tuple(
        sorted(
            (
                SongField(role, cells[0].span, cells[0].label is not None)
                for role, cells in grouped.items()
                if len(cells) == 1 and cells[0].text
            ),
            key=lambda field: field.span.start,
        )
    )


def _read_time(cell: _Cell | None, problems: list[FieldProblem]) -> int | None:
    if cell is None:
        return None
    match = _TIME.fullmatch(cell.text.strip())
    start = milliseconds(*match.group(1, 2, 3)) if match is not None else None
    if start is None:
        problems.append(
            FieldProblem("This line has an invalid time. Use a time such as 3:12.", cell.span)
        )
    return start


def milliseconds(hours: str | None, minutes: str, seconds: str) -> int | None:
    """Convert clock components to milliseconds, refusing invalid minutes or seconds."""
    if int(seconds) >= 60 or (hours is not None and int(minutes) >= 60):  # noqa: PLR2004
        return None
    return ((int(hours or 0) * 60 + int(minutes)) * 60 + int(seconds)) * 1_000
