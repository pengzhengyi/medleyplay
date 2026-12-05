/** @file View inputs with recorded actions and no running station. */

import { createRef } from "react";
import { vi } from "vitest";

import { NO_LINKS } from "../library/artistLinks";
import { NO_FAVORITES } from "../library/favoriteGroups";
import type { LibraryHeaderProps } from "../views/LibraryHeader";
import type { TrackActions } from "../views/TrackTable";
import type { LibraryNavigationActions } from "../views/useLibraryNavigationActions";
import type { ViewProps } from "../views/Views";
import { ALICE, modeOf } from "./server";

/** Header and rail commands that record calls without changing the Library. */
export function navigationActionsOf(): LibraryNavigationActions {
  return {
    onLookUp: vi.fn(),
    onModeChecked: vi.fn(),
    onOpenDevices: vi.fn(),
    onOpenShortcuts: vi.fn(),
    onSignOut: vi.fn(),
    onToggleRail: vi.fn(),
    onMinimizeRail: vi.fn(),
  };
}

/** Alice's empty Library header, Online, with commands that record calls. */
export function libraryHeaderOf(change: Partial<LibraryHeaderProps> = {}): LibraryHeaderProps {
  const actions = navigationActionsOf();
  return {
    route: { view: "library" },
    admin: true,
    providers: [],
    tracks: [],
    links: NO_LINKS,
    mode: modeOf(),
    stillSince: null,
    waitingDevices: [],
    helpKeys: ["?"],
    account: { name: ALICE.display_name, onSignOut: actions.onSignOut },
    headerRef: createRef<HTMLElement>(),
    devicesButtonRef: createRef<HTMLButtonElement>(),
    onLookUp: actions.onLookUp,
    onModeChecked: actions.onModeChecked,
    onOpenDevices: actions.onOpenDevices,
    onOpenShortcuts: actions.onOpenShortcuts,
    ...change,
  };
}

/** Track actions that record calls, with no lookup or download under way. */
export function trackActionsOf(change: Partial<TrackActions> = {}): TrackActions {
  return {
    statusOf: () => undefined,
    downloadOf: () => undefined,
    onPlay: vi.fn(),
    onPlayAll: vi.fn(),
    onPlayNext: vi.fn(),
    onAdd: vi.fn(),
    onAddToPlaylist: vi.fn(),
    onEditDetails: vi.fn(),
    onMatchLyrics: vi.fn(),
    canFind: () => false,
    onFind: vi.fn(),
    onEditSongs: vi.fn(),
    onAddFile: vi.fn(),
    onSetKind: vi.fn(),
    onFavorite: vi.fn(),
    onRate: vi.fn(),
    ...change,
  };
}

/** Alice's empty Library view, with no station or favorites; actions record calls. */
export function viewPropsOf(change: Partial<ViewProps> = {}): ViewProps {
  return {
    route: { view: "library" },
    tracks: [],
    playlists: [],
    playingId: undefined,
    actions: trackActionsOf(),
    admin: true,
    mode: null,
    onModeChecked: vi.fn(),
    onEnrichersChanged: vi.fn(),
    onKindsChanged: vi.fn(),
    waitingDevices: [],
    cancelDownload: vi.fn<ViewProps["cancelDownload"]>().mockResolvedValue(undefined),
    station: {
      seed: undefined,
      playing: undefined,
      start: () => false,
      startFavorites: () => false,
    },
    accountId: ALICE.id,
    favorites: NO_FAVORITES,
    onFavoriteArtist: vi.fn(),
    onFavoriteAlbum: vi.fn(),
    ...change,
  };
}
