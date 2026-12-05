/** @file Live Library commands and reactive data reads for memoized song rows. */

import { useLayoutEffect, useMemo, useRef } from "react";

import type { TrackActions } from "./TrackTable";

export type LibraryTrackActions = Required<
  Omit<TrackActions, "hasAlbum" | "dismissFailedDownloads">
>;

/** Keep row commands current without changing their identity on playback-only updates. */
export function useLibraryTrackActions(actions: LibraryTrackActions): LibraryTrackActions {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  }, [actions]);
  const { canFind, statusOf, downloadOf } = actions;
  return useMemo(
    () => ({
      canFind,
      statusOf,
      downloadOf,
      onPlay: (...args) => {
        latest.current.onPlay(...args);
      },
      onPlayAll: (...args) => {
        latest.current.onPlayAll(...args);
      },
      onPlayNext: (...args) => {
        latest.current.onPlayNext(...args);
      },
      onAdd: (...args) => {
        latest.current.onAdd(...args);
      },
      onFavorite: (...args) => {
        latest.current.onFavorite(...args);
      },
      onRate: (...args) => {
        latest.current.onRate(...args);
      },
      onAddToPlaylist: (...args) => {
        latest.current.onAddToPlaylist(...args);
      },
      onEditDetails: (...args) => {
        latest.current.onEditDetails(...args);
      },
      onMatchLyrics: (...args) => {
        latest.current.onMatchLyrics(...args);
      },
      onEditAlbum: (...args) => {
        latest.current.onEditAlbum(...args);
      },
      onUseAlbumCover: (...args) => latest.current.onUseAlbumCover(...args),
      onUploadAlbumCover: (...args) => latest.current.onUploadAlbumCover(...args),
      onKeepDownloaded: (...args) => latest.current.onKeepDownloaded(...args),
      onFind: (...args) => {
        latest.current.onFind(...args);
      },
      onAddFile: (...args) => {
        latest.current.onAddFile(...args);
      },
      onSetKind: (...args) => {
        latest.current.onSetKind(...args);
      },
      onEditSongs: (...args) => {
        latest.current.onEditSongs(...args);
      },
    }),
    [canFind, statusOf, downloadOf],
  );
}
