/** @file Keeps an open album page with its songs when the Library groups them again. */

import { useEffect, useState } from "react";

import type { Track } from "../api";
import { type Route, hrefOf, navigate, routeOf } from "../routes";
import { albumArtistOf, songsOf, tracksOfAlbum } from "./views";

type AlbumRoute = Extract<Route, { view: "album" }>;

interface AlbumVisit {
  readonly requested: AlbumRoute;
  readonly catalog: readonly Track[];
  readonly songs: readonly Track[];
  readonly resolved: Route;
}

const ALBUMS: Route = { view: "albums" };

/** Resolve the open album against the loaded Library and replace its address if it moved. */
export function useAlbumRoute(route: Route, catalog: readonly Track[] | undefined): Route {
  const [visit, setVisit] = useState<AlbumVisit>();
  if (route.view === "album" && catalog !== undefined) {
    if (visit?.requested !== route || visit.catalog !== catalog) {
      setVisit(readAlbumVisit(route, catalog, visit));
    }
  } else if (visit !== undefined) {
    setVisit(undefined);
  }

  const resolved = visit?.requested === route && visit.catalog === catalog ? visit.resolved : route;
  useEffect(() => {
    if (resolved !== route && hrefOf(routeOf(location.hash)) === hrefOf(route)) {
      navigate(resolved, { replace: true });
    }
  }, [resolved, route]);
  return resolved;
}

function readAlbumVisit(
  requested: AlbumRoute,
  catalog: readonly Track[],
  visit: AlbumVisit | undefined,
): AlbumVisit {
  const songs = albumSongs(requested, catalog);
  const prior =
    visit !== undefined &&
    (sameAlbum(requested, visit.requested) || sameAlbum(requested, visit.resolved))
      ? visit.songs
      : [];
  const [first] = songs;
  if (first === undefined && prior.length > 0) {
    const successor = movedAlbum(prior, catalog);
    return {
      requested,
      catalog,
      songs: successor === undefined ? [] : albumSongs(successor, catalog),
      resolved: successor ?? ALBUMS,
    };
  }

  const [before] = prior;
  const resolved =
    first !== undefined &&
    before?.id === first.id &&
    (before.album !== first.album || albumArtistOf(before) !== albumArtistOf(first))
      ? albumOf(first)
      : requested;
  return { requested, catalog, songs, resolved };
}

function sameAlbum(a: AlbumRoute, b: Route): boolean {
  return b.view === "album" && a.artist === b.artist && a.name === b.name;
}

function albumSongs(album: AlbumRoute, catalog: readonly Track[]): Track[] {
  return songsOf(tracksOfAlbum(catalog, album.artist, album.name));
}

function movedAlbum(prior: readonly Track[], catalog: readonly Track[]): AlbumRoute | undefined {
  const ids = new Set(prior.map(({ id }) => id));
  const moved = songsOf(catalog.filter(({ id }) => ids.has(id)));
  const [first] = moved;
  if (first === undefined || first.album === "" || moved.length !== prior.length) return undefined;
  const target = albumOf(first);
  return tracksOfAlbum(moved, target.artist, target.name).length === moved.length
    ? target
    : undefined;
}

function albumOf(song: Track): AlbumRoute {
  return { view: "album", artist: albumArtistOf(song), name: song.album };
}
