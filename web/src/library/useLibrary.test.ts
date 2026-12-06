import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Enricher, api } from "../api";
import { PAGE_ID } from "../page";
import {
  artistIdOf,
  detailsOf,
  downloadOf,
  downloadUnderWayOf,
  enricherOf,
  favoritesPlaylistOf,
  playlistOf,
  serve,
  signedIn,
  speakerStateOf,
  trackOf,
} from "../testing/server";
import { FakeEventSource, stream } from "../testing/events";
import { FakeUploads } from "../testing/uploads";
import { useLibrary } from "./useLibrary";

/** How many times the page asked for the Tracks. */
const asked = (calls: readonly string[]) =>
  calls.filter((call) => call === "GET /api/tracks").length;

beforeEach(() => {
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeEventSource.last = undefined;
});

describe("the Library", () => {
  it.each(["lyrics-saved", "tracks"])(
    "rereads lyrics availability after %s without reconnecting",
    async (event) => {
      const original = trackOf(1, "Intro");
      const { calls } = serve(signedIn([original]));
      const { result } = renderHook(() => useLibrary(vi.fn()));
      await waitFor(() => {
        expect(result.current.loaded).toBe(true);
      });
      serve(signedIn([{ ...original, has_lyrics: true }]));

      act(() => {
        stream().send(event, { track_ids: [1] });
      });

      await waitFor(() => {
        expect(result.current.tracks.get(1)?.has_lyrics).toBe(true);
      });
      expect(asked(calls)).toBe(1);
      serve(signedIn([original]));

      act(() => {
        stream().send(event, { track_ids: [1] });
      });

      await waitFor(() => {
        expect(result.current.tracks.get(1)?.has_lyrics).toBe(false);
      });
    },
  );

  it("reads its songs first and alone, and what shows around them once they are in", async () => {
    let answer: (() => void) | undefined;
    const songsAnswered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/tracks": { body: [trackOf(1, "Intro")], after: songsAnswered },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(calls).toContain("GET /api/tracks");
    });
    const before = [...calls];

    answer?.();

    await waitFor(() => {
      expect(calls).toContain("GET /api/playlists");
    });
    expect(result.current.loaded).toBe(true);
    expect(before).not.toContain("GET /api/playlists");
    expect(before).not.toContain("GET /api/mode");
    expect(before.filter((call) => call.startsWith("GET /api/enrichers/"))).toEqual([]);
  });

  it("reconciles the Tracks on first ready and again after reconnecting", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      stream().send("ready");
    });
    await waitFor(() => {
      expect(asked(calls)).toBe(2);
    });
    act(() => {
      stream().send("ready");
    });

    await waitFor(() => {
      expect(asked(calls)).toBe(3);
    });
  });

  it("refreshes only the confirmed song after Songs Save and rereads after reconnecting", async () => {
    serve(signedIn([trackOf(1, "Intro"), trackOf(2, "Outro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    act(() => {
      stream().send("ready");
    });
    const intro = result.current.lyricsVersion(1);
    const outro = result.current.lyricsVersion(2);
    const target = "lyrics-match:1";

    act(() => {
      stream().send("job", { id: 21, kind: "auto_match_find", target, state: "succeeded" });
      stream().send("job", { id: 22, kind: "auto_match_choose", target, state: "failed" });
    });
    expect(result.current.lyricsVersion(1)).toBe(intro);

    act(() => {
      stream().send("job", { id: 23, kind: "auto_match_choose", target, state: "succeeded" });
    });
    expect(result.current.lyricsVersion(1)).toBe(intro);

    act(() => {
      stream().send("lyrics-saved", { track_ids: [1] });
    });
    expect(result.current.lyricsVersion(1)).not.toBe(intro);
    expect(result.current.lyricsVersion(2)).toBe(outro);

    act(() => {
      stream().send("ready");
    });
    expect(result.current.lyricsVersion(2)).not.toBe(outro);
  });

  it("reloads the catalog after automatic lyric matching saves its choice", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    vi.useFakeTimers();

    act(() => {
      stream().send("job", { id: 1, kind: "auto_match_choose", state: "succeeded" });
      vi.advanceTimersByTime(1000);
    });

    expect(asked(calls)).toBe(2);
  });

  it("asks for the Tracks once, a moment after the last scan or Download to finish", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    vi.useFakeTimers();

    act(() => {
      stream().send("job", { id: 1, kind: "scan_library", state: "running" });
      stream().send("job", { id: 1, kind: "scan_library", state: "succeeded" });
      stream().send("job", { id: 2, kind: "download_source", state: "failed" });
      stream().send("job", { id: 3, kind: "cache_source", state: "succeeded" });
    });
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(asked(calls)).toBe(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(asked(calls)).toBe(2);
  });

  it("asks for the Tracks again when a change of the settings may change their kinds", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      stream().send("tracks");
    });

    await waitFor(() => {
      expect(asked(calls)).toBe(2);
    });
  });

  it("closes the event stream when the page goes", async () => {
    serve(signedIn([]));
    const { result, unmount } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    unmount();

    expect(stream().closed).toBe(true);
  });

  it("puts a refused favorite back, saying why", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "PUT /api/tracks/1/favorite": { status: 404, body: { detail: "No Track has the id 1." } },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      result.current.setFavorite(1, true);
    });
    expect(result.current.tracks.get(1)?.favorite).toBe(true);

    await waitFor(() => {
      expect(result.current.error).toBe("No Track has the id 1.");
    });
    expect(result.current.tracks.get(1)?.favorite).toBe(false);
  });
});

describe("when the Library may have changed", () => {
  it("counts a refresh with each load, and none for a heart given", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "PUT /api/tracks/1/favorite": { body: trackOf(1, "Intro", { favorite: true }) },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    const first = result.current.refreshes;

    act(() => {
      result.current.setFavorite(1, true);
    });
    await waitFor(() => {
      expect(result.current.tracks.get(1)?.favorite).toBe(true);
    });
    const afterHeart = result.current.refreshes;
    act(() => {
      stream().send("tracks");
    });

    expect(afterHeart).toBe(first);
    await waitFor(() => {
      expect(result.current.refreshes).toBe(first + 1);
    });
  });

  it("counts a refresh a moment after any Job ends, without asking for the Tracks again", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    const before = result.current.refreshes;
    vi.useFakeTimers();

    act(() => {
      stream().send("job", { id: 4, kind: "find_artist_pictures", state: "succeeded" });
      stream().send("job", { id: 5, kind: "find_artist", state: "failed" });
    });
    act(() => {
      vi.advanceTimersByTime(999);
    });
    const meanwhile = result.current.refreshes;
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(meanwhile).toBe(before);
    expect(result.current.refreshes).toBe(before + 1);
    expect(asked(calls)).toBe(1);
  });

  it("counts no refresh when only a Job making thumbnails ends", async () => {
    serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    const before = result.current.refreshes;
    vi.useFakeTimers();

    act(() => {
      stream().send("job", { id: 6, kind: "make_thumbnails", state: "succeeded" });
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(result.current.refreshes).toBe(before);
  });

  it("counts a refresh once the Tracks are read again after a change made here", async () => {
    serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    const before = result.current.refreshes;

    act(() => {
      result.current.reloadTracks();
    });

    await waitFor(() => {
      expect(result.current.refreshes).toBe(before + 1);
    });
  });
});

describe("remote play", () => {
  it("names this page on the event stream", () => {
    serve(signedIn([]));

    renderHook(() => useLibrary(vi.fn()));

    expect(stream().url).toBe(`/api/events?page=${PAGE_ID}`);
  });

  it("knows the computer playing for the Account, and when it reported by this page's clock", () => {
    serve(signedIn([]));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 10, 8, 20, 0, 3));
    const { result } = renderHook(() => useLibrary(vi.fn()));

    act(() => {
      stream().send("ready");
      stream().send("remote", { page: "host-page-0001", state: speakerStateOf(), age_ms: 3000 });
    });

    expect(result.current.speaker).toEqual({
      page: "host-page-0001",
      state: speakerStateOf(),
      reportedAt: Date.UTC(2026, 10, 8, 20, 0, 0),
    });
  });

  it("doesn't know whether a computer plays for the Account until the event stream says", () => {
    serve(signedIn([]));

    const { result } = renderHook(() => useLibrary(vi.fn()));

    expect(result.current.speaker).toBeUndefined();
  });

  it("forgets the computer once it stops playing for the Account", () => {
    serve(signedIn([]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    act(() => {
      stream().send("ready");
      stream().send("remote", { page: "host-page-0001", state: speakerStateOf(), age_ms: 0 });
    });

    act(() => {
      stream().send("remote", { page: null, state: null, age_ms: null });
    });

    expect(result.current.speaker).toBeNull();
  });

  it("tells each command for this page to whoever listens, until they stop", () => {
    serve(signedIn([]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    const heard = vi.fn();
    const stop = result.current.onCommand(heard);

    act(() => {
      stream().send("ready");
      stream().send("command", { kind: "next" });
    });
    stop();
    act(() => {
      stream().send("command", { kind: "pause" });
    });

    expect(heard.mock.calls).toEqual([[{ kind: "next" }]]);
  });
});

describe("adding a song to Playlists", () => {
  /** Mornings holds Intro; Car is kept downloaded and holds nothing yet. */
  const MORNINGS = playlistOf("p1", "Mornings", [1]);
  const CAR = { ...playlistOf("p2", "Car", []), keep_downloaded: true };

  async function libraryWith(routes: Parameters<typeof serve>[0]) {
    const sent: { path: string; body: unknown }[] = [];
    const answer = (path: string) => (body: unknown) => {
      sent.push({ path, body });
      const playlist = body as { name: string; track_ids: number[]; keep_downloaded: boolean };
      return {
        body: {
          ...playlistOf(path.split("/").at(-1) ?? "", playlist.name, playlist.track_ids),
          keep_downloaded: playlist.keep_downloaded,
        },
      };
    };
    serve({
      ...signedIn(
        [trackOf(1, "Intro"), trackOf(2, "Outro")],
        [favoritesPlaylistOf(), MORNINGS, CAR],
      ),
      "PUT /api/playlists/p1": answer("/api/playlists/p1"),
      "PUT /api/playlists/p2": answer("/api/playlists/p2"),
      ...routes,
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.playlists).toHaveLength(3);
    });
    return { result, sent };
  }

  it("puts each Playlist chosen with the song at its end, keeping its Keep downloaded", async () => {
    const { result, sent } = await libraryWith({});

    await act(() => result.current.addToPlaylists(trackOf(2, "Outro"), ["p1", "p2"], []));

    expect(sent).toEqual([
      {
        path: "/api/playlists/p1",
        body: { name: "Mornings", track_ids: [1, 2], keep_downloaded: false },
      },
      { path: "/api/playlists/p2", body: { name: "Car", track_ids: [2], keep_downloaded: true } },
    ]);
    expect(result.current.playlists.map((playlist) => playlist.track_ids)).toEqual([
      [],
      [2],
      [1, 2],
    ]);
  });

  it("makes each new Playlist named, holding just the song, listed by name", async () => {
    const created: unknown[] = [];
    vi.stubGlobal("crypto", { getRandomValues: (bytes: Uint8Array) => bytes.fill(0) });
    const { result } = await libraryWith({
      "PUT /api/playlists/00000000-0000-4000-8000-000000000000": (body: unknown) => {
        created.push(body);
        return { body: playlistOf("00000000-0000-4000-8000-000000000000", "Beach", [2]) };
      },
    });

    await act(() => result.current.addToPlaylists(trackOf(2, "Outro"), [], ["Beach"]));

    expect(created).toEqual([{ name: "Beach", track_ids: [2], keep_downloaded: false }]);
    expect(result.current.playlists.map((playlist) => playlist.name)).toEqual([
      "Favorites",
      "Beach",
      "Car",
      "Mornings",
    ]);
  });

  it("keeps the Playlists the server saved when another is refused, and says why", async () => {
    const { result } = await libraryWith({
      "PUT /api/playlists/p2": {
        status: 409,
        body: { detail: "The Playlist id p2 is already in use." },
      },
    });

    let refused: unknown;
    await act(async () => {
      await result.current
        .addToPlaylists(trackOf(2, "Outro"), ["p1", "p2"], [])
        .catch((failure: unknown) => {
          refused = failure;
        });
    });

    expect(String(refused)).toContain("already in use");

    expect(result.current.playlists.find((playlist) => playlist.id === "p1")?.track_ids).toEqual([
      1, 2,
    ]);
  });
});

describe("saving a song's details", () => {
  async function libraryOf(routes: Parameters<typeof serve>[0]) {
    serve({ ...signedIn([trackOf(7, "BV1dm4y1s7ak")]), ...routes });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    return result;
  }

  it("sends only the changes, then shows the Track as the server now has it", async () => {
    const sent: unknown[] = [];
    const result = await libraryOf({
      "POST /api/tracks/details": (body: unknown) => {
        sent.push(body);
        return { body: { changed: 1 } };
      },
      "GET /api/tracks/7": { body: trackOf(7, "ケビョウニンゲン", { year: 2014 }) },
    });

    await act(() => result.current.saveDetails(7, { title: "ケビョウニンゲン", genre: null }));

    expect(sent).toEqual([{ track_ids: [7], values: { title: "ケビョウニンゲン", genre: null } }]);
    await waitFor(() => {
      expect(result.current.tracks.get(7)).toMatchObject({ title: "ケビョウニンゲン", year: 2014 });
    });
  });

  it("counts the changes saved when the Track can't be read back at once", async () => {
    const result = await libraryOf({
      "POST /api/tracks/details": { body: { changed: 1 } },
      "GET /api/tracks/7": { status: 503, body: { detail: "Busy." } },
    });

    await act(() => result.current.saveDetails(7, { year: 2014 }));

    expect(result.current.error).toBe("");
  });

  it("shows the last save's read-back when an earlier one answers after it", async () => {
    const result = await libraryOf({ "POST /api/tracks/details": { body: { changed: 1 } } });
    const answers: ((track: ReturnType<typeof trackOf>) => void)[] = [];
    vi.spyOn(api, "track").mockImplementation(
      () =>
        new Promise((resolve) => {
          answers.push(resolve);
        }),
    );

    await act(() => result.current.saveDetails(7, { title: "Sick Human" }));
    await act(() => result.current.saveDetails(7, { title: "ケビョウニンゲン" }));
    act(() => {
      answers[1]?.(trackOf(7, "ケビョウニンゲン"));
    });
    await act(async () => {
      answers[0]?.(trackOf(7, "Sick Human"));
      await Promise.resolve();
    });

    expect(result.current.tracks.get(7)?.title).toBe("ケビョウニンゲン");
  });

  it("keeps a newer catalog rename when an older detail read answers last", async () => {
    const original = trackOf(7, "Melt", { album: "Original album" });
    let catalog = [original];
    let finishRead: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const result = await libraryOf({
      "GET /api/tracks": () => ({ body: catalog }),
      "POST /api/tracks/details": { body: { changed: 1 } },
      "GET /api/tracks/7": { after, body: { ...original, album: "First rename" } },
    });
    await act(() => result.current.saveDetails(7, { album: "First rename" }));

    catalog = [{ ...original, album: "Second rename" }];
    act(() => {
      stream().send("tracks");
    });
    await waitFor(() => {
      expect(result.current.tracks.get(7)?.album).toBe("Second rename");
    });
    await act(async () => {
      finishRead();
      await after;
    });

    expect(result.current.tracks.get(7)?.album).toBe("Second rename");
  });

  it("reads a pasted video's text, then shows the Track as the server now has it", async () => {
    const sent: unknown[] = [];
    const result = await libraryOf({
      "POST /api/tracks/7/video-text": (body: unknown) => {
        sent.push(body);
        return { body: { details: detailsOf(7), songs: [] } };
      },
      "GET /api/tracks/7": { body: trackOf(7, "ケビョウニンゲン") },
    });

    await act(() =>
      result.current.readVideoText(7, { title: "ケビョウニンゲン / wowaka", description: "" }),
    );

    expect(sent).toEqual([{ title: "ケビョウニンゲン / wowaka", description: "" }]);
    await waitFor(() => {
      expect(result.current.tracks.get(7)?.title).toBe("ケビョウニンゲン");
    });
  });

  it("shows a split file's songs as the server now has them once the file's album changes", async () => {
    const before = [
      trackOf(7, "BV1dm4y1s7ak", { split: true }),
      trackOf(8, "Opening", { segment_of: 7 }),
    ];
    const after = before.map((track) => ({ ...track, album: "Live in Osaka" }));
    let tracks = before;
    serve({
      ...signedIn(before),
      "POST /api/tracks/details": () => {
        tracks = after;
        return { body: { changed: 1 } };
      },
      "GET /api/tracks": () => ({ body: tracks }),
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    await act(() => result.current.saveDetails(7, { album: "Live in Osaka" }));

    await waitFor(() => {
      expect(result.current.tracks.get(8)?.album).toBe("Live in Osaka");
    });
  });

  it("passes on why the server refused, leaving the Track as it was", async () => {
    const result = await libraryOf({
      "POST /api/tracks/details": { status: 422, body: { detail: "year is from 1000 to 2999." } },
    });

    let refused: unknown;
    await act(async () => {
      await result.current.saveDetails(7, { year: 14 }).catch((failure: unknown) => {
        refused = failure;
      });
    });

    expect(String(refused)).toContain("year is from 1000 to 2999.");
    expect(result.current.tracks.get(7)?.title).toBe("BV1dm4y1s7ak");
  });
});

/** The answer of Bilibili's video details enricher, on, with the Tracks it may be asked about. */
const videoDetailsAnswer = (eligible: readonly number[], change: Partial<Enricher> = {}) => ({
  body: enricherOf("bilibili-details", eligible, change),
});

/** The Tracks the enricher `name` may be asked about, as the library shows them. */
const findableBy = (
  library: { findable: ReadonlyMap<string, ReadonlySet<number>> },
  name: string,
) => [...(library.findable.get(name) ?? [])];

describe("finding a song's details online", () => {
  it("offers it for the Tracks the server says can be looked up, and no others", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro"), trackOf(2, "Outro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([2]),
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));

    await waitFor(() => {
      expect(findableBy(result.current, "bilibili-details")).toEqual([2]);
    });
  });

  it("offers it for no Track when the server can't say", async () => {
    serve(signedIn([trackOf(1, "Intro")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    expect(result.current.findable.size).toBe(0);
  });

  it("asks the server to look the Track up, which then no longer offers it", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro"), trackOf(2, "Outro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1, 2]),
      "POST /api/enrichers/bilibili-details/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "bilibili-details")).toHaveLength(2);
    });

    await act(async () => {
      await result.current.find("bilibili-details", 1);
    });

    expect(calls).toContain("POST /api/enrichers/bilibili-details/tracks/1");
    expect(findableBy(result.current, "bilibili-details")).toEqual([2]);
  });

  it("follows the lookup's Job, so the Track says what it is doing until it is done", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/musicbrainz": videoDetailsAnswer([1]),
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });

    await act(async () => {
      await result.current.find("musicbrainz", 1);
    });
    const asked = result.current.lookups.get(1);
    act(() => {
      stream().send("job", { id: 7, kind: "enrich_track", state: "running" });
    });
    const running = result.current.lookups.get(1);
    act(() => {
      stream().send("job", { id: 7, kind: "enrich_track", state: "succeeded" });
    });

    expect(asked).toEqual({ enricher: "musicbrainz", state: "queued", message: "" });
    expect(running?.state).toBe("running");
    expect(result.current.lookups.get(1)?.state).toBe("succeeded");
  });

  it("stops a lookup asked for, cancelling its Job and offering it again", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/musicbrainz": videoDetailsAnswer([1]),
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
      "POST /api/jobs/7/cancel": { body: { id: 7, state: "cancelled", failure_message: "" } },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });
    await act(async () => {
      await result.current.find("musicbrainz", 1);
    });

    await act(async () => {
      await result.current.stopFinding(1);
    });

    expect(calls).toContain("POST /api/jobs/7/cancel");
    expect(result.current.lookups.get(1)).toBeUndefined();
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });
  });

  it("cancels a lookup stopped before the server answered asking for it", async () => {
    let answer: (value?: unknown) => void = () => undefined;
    const answered = new Promise((resolve) => {
      answer = resolve;
    });
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/musicbrainz": videoDetailsAnswer([1]),
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 8, state: "queued", failure_message: "" },
        after: answered,
      },
      "POST /api/jobs/8/cancel": { body: { id: 8, state: "cancelled", failure_message: "" } },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });

    await act(async () => {
      const asking = result.current.find("musicbrainz", 1);
      await result.current.stopFinding(1);
      answer();
      await asking;
    });

    expect(calls).toContain("POST /api/jobs/8/cancel");
    expect(result.current.lookups.get(1)).toBeUndefined();
  });

  it("lets a finished lookup go after a moment", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/musicbrainz": videoDetailsAnswer([1]),
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });
    await act(async () => {
      await result.current.find("musicbrainz", 1);
    });

    act(() => {
      stream().send("job", { id: 7, kind: "enrich_track", state: "succeeded" });
      vi.advanceTimersByTime(5_000);
    });

    expect(result.current.lookups.has(1)).toBe(false);
  });

  it("says why a lookup's Job failed", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/musicbrainz": videoDetailsAnswer([1]),
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
      "GET /api/jobs/7": {
        body: { id: 7, state: "failed", failure_message: "MusicBrainz didn't answer." },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });
    await act(async () => {
      await result.current.find("musicbrainz", 1);
    });

    act(() => {
      stream().send("job", { id: 7, kind: "enrich_track", state: "failed" });
    });

    await waitFor(() => {
      expect(result.current.lookups.get(1)).toEqual({
        enricher: "musicbrainz",
        state: "failed",
        message: "MusicBrainz didn't answer.",
      });
    });
  });

  it("passes on why the server refused, and keeps offering it", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1]),
      "POST /api/enrichers/bilibili-details/tracks/1": {
        status: 409,
        body: { detail: "This video was looked up in the last 24 hours." },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "bilibili-details")).toHaveLength(1);
    });

    await act(async () => {
      await expect(result.current.find("bilibili-details", 1)).rejects.toThrow(
        "This video was looked up in the last 24 hours.",
      );
    });

    expect(findableBy(result.current, "bilibili-details")).toEqual([1]);
    expect(result.current.lookups.get(1)).toEqual({
      enricher: "bilibili-details",
      state: "failed",
      message: "This video was looked up in the last 24 hours.",
    });
  });

  it("asks for the Tracks and what can be looked up again when a lookup finishes", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1]),
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });
    vi.useFakeTimers();

    act(() => {
      stream().send("job", { id: 4, kind: "enrich_track", state: "succeeded" });
      vi.advanceTimersByTime(1000);
    });
    vi.useRealTimers();

    expect(asked(calls)).toBe(2);
    // What can be looked up is read once the Tracks are drawn again.
    await waitFor(() => {
      expect(calls.filter((call) => call === "GET /api/enrichers/bilibili-details")).toHaveLength(
        2,
      );
    });
  });

  it("keeps what each enricher may be asked about apart", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro"), trackOf(2, "Outro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1]),
      "GET /api/enrichers/musicbrainz": {
        body: enricherOf("musicbrainz", [1, 2]),
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));

    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1, 2]);
    });
    expect(findableBy(result.current, "bilibili-details")).toEqual([1]);
  });

  it("offers a Track the AI waits for once its wait passes, without asking the server again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const inAMinute = new Date(Date.now() + 60_000).toISOString();
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/ai-details": {
        body: enricherOf("ai-details", [1], { waiting: { "1": inAMinute }, asks_again: true }),
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.askedRecently.get("ai-details")).toEqual(new Set([1]));
    });
    expect(findableBy(result.current, "ai-details")).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(findableBy(result.current, "ai-details")).toEqual([1]);
    expect(result.current.askedRecently.get("ai-details")).toEqual(new Set());
    expect(calls.filter((call) => call === "GET /api/enrichers/ai-details")).toHaveLength(1);
  });

  it("asks MusicBrainz about the Track, which then no longer offers that and still offers the other", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1]),
      "GET /api/enrichers/musicbrainz": {
        body: enricherOf("musicbrainz", [1]),
      },
      "POST /api/enrichers/musicbrainz/tracks/1": {
        body: { id: 7, state: "queued", failure_message: "" },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(findableBy(result.current, "musicbrainz")).toEqual([1]);
    });

    await act(async () => {
      await result.current.find("musicbrainz", 1);
    });

    expect(calls).toContain("POST /api/enrichers/musicbrainz/tracks/1");
    expect(findableBy(result.current, "musicbrainz")).toEqual([]);
    expect(findableBy(result.current, "bilibili-details")).toEqual([1]);
  });

  it("offers the AI's suggestion for the Tracks the server says it may be asked about", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro"), trackOf(2, "Outro")]),
      "GET /api/enrichers/ai-details": {
        body: enricherOf("ai-details", [2]),
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));

    await waitFor(() => {
      expect(findableBy(result.current, "ai-details")).toEqual([2]);
    });
  });

  it("asks again which Tracks each enricher may be asked about when told a setting changed", async () => {
    let eligible: readonly number[] = [];
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/ai-details": () => ({
        body: enricherOf("ai-details", eligible),
      }),
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.findable.get("ai-details")?.size).toBe(0);
    });

    eligible = [1];
    act(() => {
      result.current.refreshFindable();
    });

    await waitFor(() => {
      expect(findableBy(result.current, "ai-details")).toEqual([1]);
    });
    expect(calls.filter((call) => call === "GET /api/enrichers/ai-details")).toHaveLength(2);
  });

  it("says whether an AI provider is set up, and reads it again when asked", async () => {
    let setUp = false;
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/features": () => ({
        body: { multiple_accounts: false, providers: {}, ai_set_up: setUp },
      }),
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.aiSetUp).toBe(false);
    });

    setUp = true;
    act(() => {
      void result.current.refreshFeatures();
    });

    await waitFor(() => {
      expect(result.current.aiSetUp).toBe(true);
    });
    expect(calls.filter((call) => call === "GET /api/features")).toHaveLength(2);
  });

  it("keeps the newest answer on whether AI is set up when an older one comes later", async () => {
    let release: () => void = () => undefined;
    const older = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/features": () => {
        reads += 1;
        return reads === 1
          ? { body: { multiple_accounts: false, providers: {}, ai_set_up: false }, after: older }
          : { body: { multiple_accounts: false, providers: {}, ai_set_up: true } };
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(reads).toBe(1);
    });

    act(() => {
      void result.current.refreshFeatures();
    });
    await waitFor(() => {
      expect(result.current.aiSetUp).toBe(true);
    });
    await act(async () => {
      release();
      await older;
    });

    expect(result.current.aiSetUp).toBe(true);
  });

  it("signs out when the server says the session is over", async () => {
    const onSignedOut = vi.fn();
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/enrichers/bilibili-details": videoDetailsAnswer([1]),
      "POST /api/enrichers/bilibili-details/tracks/1": {
        status: 401,
        body: { detail: "Sign in first." },
      },
    });
    const { result } = renderHook(() => useLibrary(onSignedOut));
    await waitFor(() => {
      expect(findableBy(result.current, "bilibili-details")).toHaveLength(1);
    });

    await expect(result.current.find("bilibili-details", 1)).rejects.toThrow("Sign in first.");

    expect(onSignedOut).toHaveBeenCalledOnce();
  });
});

describe("adding music by link and by file", () => {
  const ADDED = [{ part: 1, track_id: 9, source_id: 90, job: null }];

  it("submits only the video and its part, and never sends a URL with credentials", async () => {
    const submitted = vi.fn(() => ({ body: { id: 8, state: "queued", result: null } }));
    serve({ ...signedIn([]), "POST /api/links/lookups": submitted });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    await result.current.lookUpLink(
      "https://www.bilibili.com/video/BV1Xx41117Tz?share_token=fake&p=2#share",
    );
    await expect(result.current.lookUpLink("https://user:password@b23.tv/night")).rejects.toThrow(
      "video link",
    );

    expect(submitted).toHaveBeenCalledExactlyOnceWith({
      link: "https://www.bilibili.com/video/BV1Xx41117Tz?p=2",
    });
  });
  it("asks for the Tracks again once a link's parts are added", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "POST /api/links/lookups/8": { body: ADDED },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    const added = await result.current.addLink(8, "best", [
      { part: 1, title: "Night Drive", artist: "Blue Room" },
    ]);

    expect(added).toEqual(ADDED);
    await waitFor(() => {
      expect(asked(calls)).toBe(2);
    });
  });

  it("looks a link up, passing on why the server refused", async () => {
    serve({
      ...signedIn([]),
      "POST /api/links/lookups": { status: 422, body: { detail: "medleyplay can't add music." } },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    await expect(result.current.lookUpLink("BV1Xx41117Tz")).rejects.toThrow(
      "medleyplay can't add music.",
    );
  });

  it("signs out when the server says the session is over", async () => {
    serve({
      ...signedIn([]),
      "POST /api/links/lookups": { status: 401, body: { detail: "Sign in first." } },
    });
    const onSignedOut = vi.fn();
    const { result } = renderHook(() => useLibrary(onSignedOut));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    await expect(result.current.lookUpLink("BV1Xx41117Tz")).rejects.toThrow();

    expect(onSignedOut).toHaveBeenCalledOnce();
  });

  it("asks for the Tracks again once a file is added", async () => {
    const { calls } = serve(signedIn([trackOf(1, "Intro")]));
    const uploads = FakeUploads.install();
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    const sent = result.current.addFile(
      1,
      new File(["abcd"], "intro.wav"),
      () => undefined,
      new AbortController().signal,
    );
    uploads.last.answer(200, JSON.stringify(downloadOf(1, "downloaded")));
    await sent;

    await waitFor(() => {
      expect(asked(calls)).toBe(2);
    });
  });
});

describe("favorite artists and albums", () => {
  it("loads them with the Tracks, artists by id and albums as the Library names them", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro", { artist: "朴树" })]),
      "GET /api/favorites": {
        body: {
          artists: [{ id: artistIdOf("朴树") }],
          albums: [{ artist: "朴树", name: "生如夏花" }],
        },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));

    await waitFor(() => {
      expect(result.current.favoriteGroups.artistIds.has(artistIdOf("朴树"))).toBe(true);
    });
    expect(result.current.favoriteGroups.albums.has("朴树\n生如夏花")).toBe(true);
  });

  it("favorites an artist at once, then shows what the server keeps", async () => {
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro", { artist: "朴树" })]),
      [`PUT /api/favorites/artists/${artistIdOf("朴树")}`]: {
        body: { artists: [{ id: artistIdOf("朴树") }], albums: [] },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      result.current.setArtistFavorite(artistIdOf("朴树"), true);
    });
    const atOnce = result.current.favoriteGroups.artistIds.has(artistIdOf("朴树"));

    expect(atOnce).toBe(true);
    await waitFor(() => {
      expect(calls).toContain(`PUT /api/favorites/artists/${artistIdOf("朴树")}`);
    });
    expect(result.current.favoriteGroups.artistIds.has(artistIdOf("朴树"))).toBe(true);
  });

  it("takes an album's heart back, saying why, when the server refuses", async () => {
    serve({
      ...signedIn([trackOf(1, "Intro")]),
      "PUT /api/albums/favorite": {
        status: 422,
        body: { detail: "An album's name must be 1-512 characters." },
      },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      result.current.setAlbumFavorite("朴树", "生如夏花", true);
    });

    await waitFor(() => {
      expect(result.current.error).toBe("An album's name must be 1-512 characters.");
    });
    expect(result.current.favoriteGroups.albums.size).toBe(0);
  });
});

describe("the Downloads under way", () => {
  it.each(["succeeded", "failed"] as const)(
    "refreshes active jobs and the catalog when a download %s before the stream first became ready",
    async (outcome) => {
      let active = true;
      const original = trackOf(9, "Night Drive");
      const finished =
        outcome === "succeeded"
          ? { ...original, downloaded: true }
          : { ...original, download_failed: true, download_failure_job_id: 509 };
      serve({
        ...signedIn([original]),
        "GET /api/tracks": () => ({ body: [active ? original : finished] }),
        "GET /api/downloads": () => ({ body: active ? [downloadUnderWayOf(9)] : [] }),
      });
      const { result } = renderHook(() => useLibrary(vi.fn()));
      await waitFor(() => {
        expect(result.current.downloading).toHaveLength(1);
      });

      active = false;
      act(() => {
        stream().send("ready");
      });

      await waitFor(() => {
        expect(result.current.downloading).toEqual([]);
        expect(result.current.tracks.get(9)).toEqual(finished);
      });
    },
  );

  it("asks for the Tracks again when a Download is for a song not read yet, as one just added is", async () => {
    let reads = 0;
    const { calls } = serve({
      ...signedIn([trackOf(1, "Intro")]),
      "GET /api/tracks": () => {
        reads += 1;
        return {
          body:
            reads === 1 ? [trackOf(1, "Intro")] : [trackOf(1, "Intro"), trackOf(9, "Night Drive")],
        };
      },
      "GET /api/downloads": { body: [downloadUnderWayOf(9)] },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));

    await waitFor(() => {
      expect([...result.current.tracks.values()].map((track) => track.title)).toEqual([
        "Intro",
        "Night Drive",
      ]);
    });
    expect(asked(calls)).toBe(2);
  });

  it("moves each on as its Job runs, and drops it once done", async () => {
    serve({
      ...signedIn([trackOf(9, "Night Drive")]),
      "GET /api/downloads": { body: [downloadUnderWayOf(9)] },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.downloading.map(({ job }) => job.state)).toEqual(["queued"]);
    });

    act(() => {
      stream().send("job", {
        id: 509,
        kind: "download_source",
        state: "running",
        progress: { fraction: 0.42, message: "" },
      });
    });

    expect(result.current.downloading.map(({ job }) => job.progress?.fraction)).toEqual([0.42]);
    act(() => {
      stream().send("job", { id: 509, kind: "download_source", state: "succeeded" });
    });
    expect(result.current.downloading).toEqual([]);
  });

  it("asks for them again when a Download it doesn't hold starts", async () => {
    const { calls } = serve(signedIn([trackOf(9, "Night Drive")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      stream().send("job", { id: 509, kind: "download_source", state: "queued" });
    });

    await waitFor(() => {
      expect(calls.filter((call) => call === "GET /api/downloads")).toHaveLength(2);
    });
  });

  it("follows each of several Job events told at once", async () => {
    serve({
      ...signedIn([trackOf(8, "Mixtape"), trackOf(9, "Night Drive")]),
      "GET /api/downloads": { body: [downloadUnderWayOf(8), downloadUnderWayOf(9)] },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.downloading).toHaveLength(2);
    });

    act(() => {
      stream().send("job", { id: 508, kind: "download_source", state: "succeeded" });
      stream().send("job", { id: 509, kind: "download_source", state: "running" });
    });

    expect(result.current.downloading.map(({ job }) => [job.id, job.state])).toEqual([
      [509, "running"],
    ]);
  });

  it("keeps a Download that ended gone when an older list arrives after it", async () => {
    let answer = (): void => undefined;
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    serve({
      ...signedIn([trackOf(9, "Night Drive")]),
      "GET /api/downloads": { body: [downloadUnderWayOf(9)], after: late },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    act(() => {
      stream().send("job", { id: 509, kind: "download_source", state: "succeeded" });
    });
    await act(async () => {
      answer();
      await late;
    });

    expect(result.current.downloading).toEqual([]);
  });

  it("keeps transfer progress received while the download list is loading", async () => {
    let answer = (): void => undefined;
    const late = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { calls } = serve({
      ...signedIn([trackOf(9, "Night Drive")]),
      "GET /api/downloads": { body: [downloadUnderWayOf(9)], after: late },
    });
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(calls).toContain("GET /api/downloads");
    });

    act(() => {
      stream().send("job", {
        id: 509,
        kind: "download_source",
        state: "running",
        progress: { fraction: 0.42, message: "Downloading" },
      });
    });
    await act(async () => {
      answer();
      await late;
    });

    expect(
      result.current.downloading.map(({ job }) => [job.state, job.progress?.fraction]),
    ).toEqual([["running", 0.42]]);
  });

  it("asks once about a Download it can't find, however often its Job is told of", async () => {
    const { calls } = serve(signedIn([trackOf(9, "Night Drive")]));
    const { result } = renderHook(() => useLibrary(vi.fn()));
    await waitFor(() => {
      expect(result.current.loaded).toBe(true);
    });

    for (const fraction of [0.1, 0.2, 0.3]) {
      await act(async () => {
        stream().send("job", {
          id: 700,
          kind: "download_source",
          state: "running",
          progress: { fraction, message: "" },
        });
        await Promise.resolve();
      });
    }

    expect(calls.filter((call) => call === "GET /api/downloads")).toHaveLength(2);
  });
});
