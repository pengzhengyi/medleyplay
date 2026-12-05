/** @file Album row ranges and bounded, Account-local gallery positions. */

import { type Album, fold } from "../library/views";

/** An album's position below the sticky header, with an index for deletion fallback. */
export interface AlbumAnchor {
  readonly key: string;
  readonly index: number;
  readonly offset: number;
}

/** The last visible album and reading mode for one Albums route. */
export interface AlbumPosition {
  readonly anchor: AlbumAnchor;
  readonly all: boolean;
}

/** Keeps the eight most recently saved Albums routes for one Account. */
export class AlbumPositions {
  private readonly positions = new Map<string, AlbumPosition>();

  constructor(readonly accountId: number) {}

  read(route: string): AlbumPosition | undefined {
    return this.positions.get(route);
  }

  save(route: string, position: AlbumPosition): void {
    this.positions.delete(route);
    this.positions.set(route, position);
    if (this.positions.size > 8) {
      const oldest = this.positions.keys().next().value;
      if (oldest !== undefined) this.positions.delete(oldest);
    }
  }
}

/** Matches the catalog's folded artist-and-album grouping, including whitespace. */
export const albumIdentity = (album: Pick<Album, "artist" | "name">): string =>
  fold(`${album.artist}\n${album.name}`);

/** Fits complete card columns, such as three 160px cards and two 12px gaps in 504px. */
export const albumColumns = (width: number, minimum: number, gap: number): number =>
  Math.max(1, Math.floor((width + gap) / (minimum + gap)));

/** Adds native keyboard entry rows and retained focus rows without filling intervening gaps. */
export function retainedRows(
  visible: readonly number[],
  count: number,
  pinned: readonly number[],
): number[] {
  return [...new Set([0, count - 1, ...visible, ...pinned])]
    .filter((index) => index >= 0 && index < count)
    .sort((a, b) => a - b);
}

/** Finds the anchor after sorting; only a missing identity falls back to its old position. */
export function anchorIndex(keys: readonly string[], anchor: AlbumAnchor): number {
  const found = keys.indexOf(anchor.key);
  return found >= 0 ? found : Math.min(anchor.index, keys.length - 1);
}
