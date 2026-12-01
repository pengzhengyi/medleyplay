/** @file Album and artist pages prepared from one immutable Library and artist-link snapshot. */

import type { Track } from "../api";
import type { ArtistLinks } from "./artistLinks";
import {
  albumArtistOf,
  albumFileOf,
  albumsOf,
  artistMosaic,
  artistNamesOf,
  artistProfileGroup,
  artistWrittenOf,
  songsOf,
  tracksOfAlbum,
  wholeArtistCredit,
} from "./views";

interface PreparedAlbumPage {
  readonly songs: readonly Track[];
  readonly file: Track | undefined;
  readonly cover: string | null;
}

interface PreparedArtistPage {
  readonly name: string;
  readonly songs: readonly Track[];
}

export interface PreparedPages {
  readonly songs: readonly Track[];
  readonly pictures: ReadonlySet<string>;
  readonly album: (artist: string, name: string) => PreparedAlbumPage;
  readonly artist: (name: string, id?: string) => PreparedArtistPage;
}

interface ArtistIndex {
  readonly byGroup: ReadonlyMap<string, readonly Track[]>;
  readonly byArtistId: ReadonlyMap<string, readonly Track[]>;
}

const NO_SONGS: readonly Track[] = [];

/** Reuse page lookup data while the catalog and artist links remain unchanged. */
export function playingPageReader(tracks: readonly Track[], links: ArtistLinks | undefined) {
  const songs = songsOf(tracks);
  let byId: ReadonlyMap<number, Track> | undefined;
  let artistIndex: ArtistIndex | undefined;
  const allTracks = () => (byId ??= new Map(tracks.map((track) => [track.id, track])));
  const readAlbum = (artist: string, name: string): PreparedAlbumPage => {
    const members = tracksOfAlbum(songs, artist, name);
    const file = albumFileOf(members, allTracks());
    return { songs: members, file, cover: file?.cover ?? albumsOf(members)[0]?.cover ?? null };
  };
  const readArtist = (written: string, id?: string): PreparedArtistPage => {
    const index = (artistIndex ??= indexArtists(songs, links));
    const bound = id === undefined ? undefined : index.byArtistId.get(id);
    const name =
      (id === undefined || bound === undefined ? undefined : artistWrittenOf(bound, id)) ?? written;
    return {
      name,
      songs: index.byGroup.get(artistProfileGroup(name, id, links)) ?? NO_SONGS,
    };
  };
  function prepare(current?: number, next?: number): PreparedPages {
    const albums = new Map<string, ReturnType<typeof readAlbum>>();
    const artists = new Map<string, ReturnType<typeof readArtist>>();
    const pictures = new Set<string>();
    for (const id of current === undefined ? [] : [current, next]) {
      const track = id === undefined ? undefined : allTracks().get(id);
      if (track === undefined) continue;
      const artist = albumArtistOf(track);
      const albumKey = JSON.stringify([artist, track.album]);
      if (track.album && !albums.has(albumKey)) {
        const page = readAlbum(artist, track.album);
        albums.set(albumKey, page);
        if (page.cover) pictures.add(page.cover);
      }
      artistNamesOf(track).forEach((name, index) => {
        const bound = track.artist_ids[index];
        const key = JSON.stringify([name, bound]);
        if (!name || artists.has(key)) return;
        const page = readArtist(name, bound);
        artists.set(key, page);
        const photo = links?.photoOf(links.groupOfBound(page.name, bound));
        if (photo) {
          pictures.add(photo);
        } else {
          for (const cover of artistMosaic(page.songs)) pictures.add(cover);
        }
      });
    }
    return {
      songs,
      pictures,
      album: (artist: string, name: string) =>
        albums.get(JSON.stringify([artist, name])) ?? readAlbum(artist, name),
      artist: (name: string, id?: string) =>
        artists.get(JSON.stringify([name, id])) ?? readArtist(name, id),
    };
  }
  return { songs, album: readAlbum, artist: readArtist, prepare };
}

/** Read an album from a fresh catalog without preparing playback pages or artist indexes. */
export function albumPageOf(
  tracks: readonly Track[],
  artist: string,
  name: string,
): PreparedAlbumPage {
  return playingPageReader(tracks, undefined).album(artist, name);
}

function indexArtists(songs: readonly Track[], links: ArtistLinks | undefined): ArtistIndex {
  const byGroup = new Map<string, Track[]>();
  const byArtistId = new Map<string, Track[]>();
  for (const song of songs) {
    const names = artistNamesOf(song);
    const groups = new Set(
      names.map((name, place) => artistProfileGroup(name, song.artist_ids[place], links)),
    );
    const whole = wholeArtistCredit(song, names);
    if (whole !== undefined) groups.add(artistProfileGroup(whole, undefined, links));
    for (const group of groups) addSong(byGroup, group, song);
    const ids = new Set(song.artist_ids.filter((_, place) => song.artists[place] !== undefined));
    for (const id of ids) addSong(byArtistId, id, song);
  }
  return { byGroup, byArtistId };
}

function addSong(index: Map<string, Track[]>, key: string, song: Track): void {
  const existing = index.get(key);
  if (existing === undefined) index.set(key, [song]);
  else existing.push(song);
}
