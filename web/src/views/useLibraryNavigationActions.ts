/** @file Commands for the Library's header and navigation rail. */

import { useLayoutEffect, useMemo, useRef } from "react";

import type { Mode } from "../api";

export interface LibraryNavigationActions {
  readonly onLookUp: (link: string) => void;
  readonly onModeChecked: (mode: Mode) => void;
  readonly onOpenDevices: () => void;
  readonly onOpenShortcuts: () => void;
  readonly onSignOut: () => void;
  readonly onToggleRail: () => void;
  readonly onMinimizeRail: () => void;
}

/** Keep navigation commands stable while calling the latest committed callbacks. */
export function useLibraryNavigationActions(
  actions: LibraryNavigationActions,
): LibraryNavigationActions {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  }, [actions]);
  return useMemo(
    () => ({
      onLookUp: (link) => {
        latest.current.onLookUp(link);
      },
      onModeChecked: (mode) => {
        latest.current.onModeChecked(mode);
      },
      onOpenDevices: () => {
        latest.current.onOpenDevices();
      },
      onOpenShortcuts: () => {
        latest.current.onOpenShortcuts();
      },
      onSignOut: () => {
        latest.current.onSignOut();
      },
      onToggleRail: () => {
        latest.current.onToggleRail();
      },
      onMinimizeRail: () => {
        latest.current.onMinimizeRail();
      },
    }),
    [],
  );
}
