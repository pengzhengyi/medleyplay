"""The local album encoder joins inputs without exceeding its resource limits."""

# cspell:ignore alac getrlimit NOFILE RLIMIT setrlimit

import shutil
from contextlib import nullcontext
from pathlib import Path

import pytest

from medleyplay.host_os.limits import ENFORCES_FILE_SIZE
from medleyplay.plugin_host.job import AnswerFailedError
from medleyplay.programs import joined_audio
from medleyplay.programs.joined_audio import join_audio, join_tools
from tests.support.audio import m4a_tone


@pytest.mark.posix_only
def test_sixty_parts_join_with_fewer_than_sixty_available_file_descriptors(tmp_path: Path) -> None:
    import resource  # noqa: PLC0415, TID251 -- the descriptor limit this test lowers is POSIX's

    tools = join_tools()
    if tools is None:
        pytest.skip("Synthetic concatenation requires FFmpeg and ffprobe.")
    clip = tmp_path / "tone.m4a"
    m4a_tone(tools[0], clip, frequency=440, sample_rate=44100, channels=1, codec="alac")
    inputs = [tmp_path / f"part-{index}.m4a" for index in range(60)]
    for path in inputs:
        shutil.copyfile(clip, path)
    output = tmp_path / "album.m4a"
    old_limits = resource.getrlimit(resource.RLIMIT_NOFILE)
    resource.setrlimit(resource.RLIMIT_NOFILE, (40, old_limits[1]))
    try:
        duration = join_audio(tools, inputs, output, 3_000_000)
    finally:
        resource.setrlimit(resource.RLIMIT_NOFILE, old_limits)

    assert duration == pytest.approx(60_000, abs=75)


def test_an_encode_stopped_at_the_byte_limit_is_not_a_complete_album(tmp_path: Path) -> None:
    tools = join_tools()
    if tools is None:
        pytest.skip("Synthetic concatenation requires FFmpeg and ffprobe.")
    clip = tmp_path / "tone.m4a"
    m4a_tone(tools[0], clip, frequency=440, sample_rate=44100, channels=1, codec="alac")
    output = tmp_path / "album.m4a"
    limit = 4096

    with pytest.raises(AnswerFailedError, match="limit"):
        join_audio(tools, [clip, clip], output, limit)

    size = output.stat().st_size
    assert size == limit if ENFORCES_FILE_SIZE else size <= limit


def test_where_the_system_sets_no_file_limit_ffmpeg_stops_the_album_just_past_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = join_tools()
    if tools is None:
        pytest.skip("Synthetic concatenation requires FFmpeg and ffprobe.")
    monkeypatch.setattr(joined_audio, "ENFORCES_FILE_SIZE", False)
    monkeypatch.setattr(joined_audio, "file_size_limit", lambda _: nullcontext())
    clip = tmp_path / "tone.m4a"
    m4a_tone(tools[0], clip, frequency=440, sample_rate=44100, channels=1, codec="alac")
    output = tmp_path / "album.m4a"
    # Thirty seconds of audio would take about 900 kB; FFmpeg stops a few hundred
    # kilobytes past its limit, so the file stays far smaller than the whole album.
    limit = 100_000

    with pytest.raises(AnswerFailedError, match="limit"):
        join_audio(tools, [clip] * 30, output, limit)

    assert output.stat().st_size < limit + 500_000


def test_where_the_system_sets_no_file_limit_an_album_well_within_it_is_kept(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = join_tools()
    if tools is None:
        pytest.skip("Synthetic concatenation requires FFmpeg and ffprobe.")
    monkeypatch.setattr(joined_audio, "ENFORCES_FILE_SIZE", False)
    monkeypatch.setattr(joined_audio, "file_size_limit", lambda _: nullcontext())
    clip = tmp_path / "tone.m4a"
    m4a_tone(tools[0], clip, frequency=440, sample_rate=44100, channels=1, codec="alac")

    duration = join_audio(tools, [clip, clip], tmp_path / "album.m4a", 3_000_000)

    assert duration == pytest.approx(2_000, abs=75)
