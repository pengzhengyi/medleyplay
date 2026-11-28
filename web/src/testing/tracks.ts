/** @file Catalog fixtures shared by component and browser tests. */

import type { Track } from "../api";
import { fold } from "../library/views";

/** A Track that can play, with `title` and the id `id`. */
export function trackOf(id: number, title: string, change: Partial<Track> = {}): Track {
  const artist = change.artist ?? "The Band";
  const artists = change.artists ?? (artist.trim() === "" ? [] : [artist.trim()]);
  return {
    id,
    title,
    artist,
    album: "Blue",
    album_artist: "",
    track_number: null,
    disc_number: null,
    year: null,
    genre: "",
    duration_ms: 187_000,
    added_at: "2026-10-01T12:00:00Z",
    favorite: false,
    rating: null,
    play_count: 0,
    last_played_at: null,
    availability: "ok",
    downloaded: false,
    download_failed: false,
    download_failure_job_id: null,
    site: null,
    video: null,
    segment_of: null,
    split: false,
    has_lyrics: false,
    kind: "song",
    kind_reason:
      change.segment_of !== undefined && change.segment_of !== null
        ? "segment"
        : change.split === true
          ? "split"
          : "length",
    cover: null,
    community: null,
    album_rating: null,
    ...change,
    artists,
    artist_ids: change.artist_ids ?? artists.map(artistIdOf),
  };
}

/**
 * The id of the Library's artist a name names, as the server binds a name no one linked:
 * one artist for each name, compared folded.
 */
export function artistIdOf(name: string): string {
  return `artist-${fold(name.trim())}`;
}
