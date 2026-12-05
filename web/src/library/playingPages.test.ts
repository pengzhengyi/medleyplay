import { describe, expect, it, vi } from "vitest";

import {
  OTHER_JAY,
  artistIdOf,
  artistNameOf,
  knownArtistOf,
  trackOf,
  twoJaysNames,
  twoJaysSongs,
} from "../testing/server";
import { NO_LINKS, linksOf } from "./artistLinks";
import { albumPageOf, playingPageReader } from "./playingPages";
import { artistWrittenOf, tracksOfArtist } from "./views";

/**
 * One artist, written as A and B on Duet, then C on each of two songs.
 *
 * | Song | Written credit | Individual credits | Bound IDs |
 * | --- | --- | --- | --- |
 * | Duet | A / B | A, B | same, same |
 * | First C | C | C | same |
 * | Second C | C | C | same |
 */
function linkedCredits() {
  const id = artistIdOf("A");
  const tracks = [
    trackOf(1, "Duet", { artist: "A / B", artists: ["A", "B"], artist_ids: [id, id] }),
    trackOf(2, "First C", { artist: "C", artist_ids: [id] }),
    trackOf(3, "Second C", { artist: "C", artist_ids: [id] }),
  ];
  const artist = knownArtistOf("linked", "A", { photo: "portrait" });
  const links = linksOf(
    { names: ["A", "B", "C"].map((name) => artistNameOf(name, artist.id)), artists: [artist] },
    tracks,
  );
  return { tracks, links, id };
}

describe("the album and artist pages prepared during playback", () => {
  it("prepares the shared album once and the artists of both queue entries, not the rest", () => {
    const tracks = [
      trackOf(1, "First", {
        album: "Sampler",
        album_artist: "Various",
        artist: "A",
        artists: ["A"],
        cover: null,
      }),
      trackOf(2, "Second", {
        album: "Sampler",
        album_artist: "Various",
        artist: "B",
        artists: ["B"],
        cover: "sleeve",
      }),
      trackOf(3, "Unrelated", { album: "Other", artist: "C", artists: ["C"], cover: "other" }),
    ];
    const links = { ...NO_LINKS, photoOf: (group: string) => (group === "a" ? "portrait" : null) };

    const pages = playingPageReader(tracks, links).prepare(1, 2);

    expect(pages.album("Various", "Sampler").songs.map((song) => song.id)).toEqual([1, 2]);
    expect(pages.artist("B").songs.map((song) => song.id)).toEqual([2]);
    expect([...pages.pictures].sort()).toEqual(["portrait", "sleeve"]);
  });

  it("prepares the photo for the bound artist instead of a namesake's photo", () => {
    const tracks = twoJaysSongs();
    const provider = knownArtistOf("known-jay", "Jay", { photo: "namesake-photo" });
    const links = linksOf(
      {
        names: [
          { ...artistNameOf("Jay", provider.id), artist_ids: [artistIdOf("Jay"), OTHER_JAY] },
        ],
        artists: [provider],
        profiles: {
          [artistIdOf("Jay")]: {
            shown_as: null,
            about: null,
            photo: "household-photo",
            musicbrainz_id: provider.id,
          },
        },
      },
      tracks,
    );

    const pages = playingPageReader(tracks, links).prepare(1, 2);

    expect([...pages.pictures]).toEqual(["household-photo"]);
  });

  it("does not warm the next entry alone when there is no current song", () => {
    const tracks = [trackOf(1, "First", { cover: "sleeve" })];
    expect([...playingPageReader(tracks, NO_LINKS).prepare(undefined, 1).pictures]).toEqual([]);
  });

  it("reuses the song list across queue changes", () => {
    const tracks = [trackOf(1, "First"), trackOf(2, "Second")];
    const reader = playingPageReader(tracks, NO_LINKS);

    const first = reader.prepare(1, 2);
    const second = reader.prepare(2, 1);

    expect(first.songs).toBe(reader.songs);
    expect(second.songs).toBe(reader.songs);
  });

  it("leaves ID and artist lookup data unread when no current entry is prepared", () => {
    const track = trackOf(1, "First");
    const id = vi.fn(() => 1);
    const artists = vi.fn(() => ["The Band"]);
    Object.defineProperty(track, "id", { get: id });
    Object.defineProperty(track, "artists", { get: artists });

    const pages = playingPageReader([track], NO_LINKS).prepare(undefined, 1);

    expect([...pages.pictures]).toEqual([]);
    expect(id).not.toHaveBeenCalled();
    expect(artists).not.toHaveBeenCalled();
  });

  it("does not revisit an unrelated artist's credits after the reader has prepared a page", () => {
    const unrelated = trackOf(3, "Unrelated", { artist: "C" });
    const credits = vi.fn(() => ["C"]);
    Object.defineProperty(unrelated, "artists", { get: credits });
    const tracks = [
      trackOf(1, "First", { artist: "A" }),
      trackOf(2, "Second", { artist: "B" }),
      unrelated,
    ];
    const reader = playingPageReader(tracks, NO_LINKS);
    reader.prepare(1);
    expect(credits).toHaveBeenCalled();
    credits.mockClear();

    const pages = reader.prepare(2);
    const missing = pages.artist("Nobody", "unknown-artist");

    expect(pages.artist("B").songs).toEqual([tracks[1]]);
    expect(missing.songs).toEqual([]);
    expect(credits).not.toHaveBeenCalled();
  });

  it("keeps linked songs in input order without counting duplicate credits twice", () => {
    const { tracks, links, id } = linkedCredits();
    const reader = playingPageReader(tracks, links);

    const page = reader.artist("Stale spelling", id);

    expect(page.name).toBe("C");
    expect(page.name).toBe(artistWrittenOf(tracks, id));
    expect(page.songs).toEqual(tracksOfArtist(tracks, page.name, links, id));
    expect(page.songs).toEqual(tracks);
    expect(reader.artist("A / B").songs).toEqual([tracks[0]]);
  });

  it("counts a single credit and its distinct whole credit once when their groups coincide", () => {
    const track = trackOf(1, "Song", {
      artist: "Whole credit",
      artists: ["Individual"],
    });
    const links = { ...NO_LINKS, groupOfBound: () => "shared" };

    const reader = playingPageReader([track], links);

    expect(reader.artist("Individual").songs).toEqual([track]);
    expect(reader.artist("Whole credit").songs).toEqual([track]);
  });

  it("keeps each input song with a single credit even when their Track IDs coincide", () => {
    const first = trackOf(1, "First", { artist: "A" });
    const second = { ...first, title: "Second" };

    const page = playingPageReader([first, second], NO_LINKS).artist("A", first.artist_ids[0]);

    expect(page.songs).toEqual([first, second]);
  });

  it("keeps the first written name when bound-name counts tie", () => {
    const id = artistIdOf("First name");
    const tracks = ["First name", "Later name", "Later name", "First name"].map((artist, i) =>
      trackOf(i + 1, `Song ${String(i + 1)}`, { artist, artist_ids: [id] }),
    );

    const page = playingPageReader(tracks, undefined).artist("Stale name", id);

    expect(page.name).toBe("First name");
    expect(page.songs).toEqual(tracksOfArtist(tracks, "First name", undefined, id));
  });

  it("does not invent a preferred spelling for a binding without a raw credit name", () => {
    const id = artistIdOf("Fallback");
    const track = trackOf(1, "Song", {
      artist: "Fallback",
      artists: [],
      artist_ids: [id],
    });
    const reader = playingPageReader([track], undefined);

    expect(reader.artist("Requested", id).name).toBe("Requested");
    expect(reader.artist("Fallback", id).songs).toEqual([track]);
  });

  it("joins linked credits written in different scripts", () => {
    const alias = "\u62ab\u5934\u58eb";
    const tracks = [
      trackOf(1, "First", { artist: "The Beatles" }),
      trackOf(2, "Second", { artist: alias }),
    ];
    const artist = knownArtistOf("beatles", "The Beatles");
    const links = linksOf(
      {
        names: [artistNameOf("The Beatles", artist.id), artistNameOf(alias, artist.id)],
        artists: [artist],
      },
      tracks,
    );

    expect(playingPageReader(tracks, links).artist(alias).songs).toEqual(tracks);
  });

  it.each([undefined, artistIdOf("Jay"), OTHER_JAY])(
    "keeps namesake membership for artist ID %s",
    (id) => {
      const tracks = twoJaysSongs();
      const links = linksOf(twoJaysNames(), tracks);

      const page = playingPageReader(tracks, links).artist("Jay", id);

      expect(page.songs).toEqual(tracksOfArtist(tracks, "Jay", links, id));
      expect(page.songs).toHaveLength(1);
    },
  );

  it("retains the whitespace distinction between absent links and no links", () => {
    const tracks = [
      trackOf(1, "Padded", { artist: " RYO ", artists: [" RYO "] }),
      trackOf(2, "Plain", { artist: "ryo" }),
    ];

    const absent = playingPageReader(tracks, undefined).artist("ryo");
    const unlinked = playingPageReader(tracks, NO_LINKS).artist("ryo");

    expect(absent.songs).toEqual([tracks[1]]);
    expect(unlinked.songs).toEqual(tracks);
  });

  it("reads empty artist and album names without adding their pictures to lookahead", () => {
    const track = trackOf(1, "Unnamed", { artist: "", album: "", cover: "cover" });
    const pages = playingPageReader([track], NO_LINKS).prepare(1);

    expect(pages.artist("").songs).toEqual([track]);
    expect(pages.album("", "").songs).toEqual([track]);
    expect([...pages.pictures]).toEqual([]);
  });

  it("resolves split-file parents and validates an album from the fresh catalog", () => {
    const file = trackOf(1, "Album", { split: true, kind: "album", cover: "sleeve" });
    const song = trackOf(2, "Song", { segment_of: 1 });
    const pages = playingPageReader([file, song], NO_LINKS).prepare(1, 2);
    const artistCredits = vi.fn(() => song.artists);
    const moved = { ...song, album: "Elsewhere" };
    Object.defineProperty(moved, "artists", { get: artistCredits });

    const fresh = albumPageOf([file, moved], "The Band", "Blue");

    expect(pages.album("The Band", "Blue")).toEqual({
      songs: [song],
      file,
      cover: "sleeve",
    });
    expect(pages.artist("The Band").songs).toEqual([song]);
    expect([...pages.pictures]).toEqual(["sleeve"]);
    expect(fresh).toEqual({ songs: [], file: undefined, cover: null });
    expect(artistCredits).not.toHaveBeenCalled();
  });

  it("leaves Track IDs unread when the fresh catalog has no songs in the requested album", () => {
    const track = trackOf(1, "Song", { album: "Elsewhere" });
    const id = vi.fn(() => 1);
    Object.defineProperty(track, "id", { get: id });

    const page = albumPageOf([track], "The Band", "Missing");

    expect(page).toEqual({ songs: [], file: undefined, cover: null });
    expect(id).not.toHaveBeenCalled();
  });

  it("keeps reader snapshots independent when the catalog and artist links change", () => {
    const before = trackOf(1, "Before", { artist: "A", cover: "old-cover" });
    const after = { ...before, title: "After", cover: "new-cover" };
    const old = playingPageReader([before], { ...NO_LINKS, photoOf: () => "old-photo" });
    old.prepare(1);
    const fresh = playingPageReader([after], { ...NO_LINKS, photoOf: () => "new-photo" });

    expect([...fresh.prepare(1).pictures]).toEqual(["new-cover", "new-photo"]);
    expect(fresh.artist("A").songs).toEqual([after]);
    expect([...old.prepare(1).pictures]).toEqual(["old-cover", "old-photo"]);
    expect(old.artist("A").songs).toEqual([before]);
  });
});
