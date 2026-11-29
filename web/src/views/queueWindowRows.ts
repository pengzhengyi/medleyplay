/** @file Logical rows retained outside the visible queue window. */

export interface QueueWindowRow {
  readonly key: string;
  readonly entryKey?: string;
  readonly groupKey?: string;
}

export interface QueueRowIndex {
  readonly byKey: ReadonlyMap<string, number>;
  readonly entries: readonly number[];
  readonly entryPlaces: ReadonlyMap<string, number>;
}

/** Index stable display identities once per queue change. */
export function indexQueueRows(rows: readonly QueueWindowRow[]): QueueRowIndex {
  const entries = rows.flatMap((row, index) => (row.entryKey === undefined ? [] : [index]));
  return {
    byKey: new Map(rows.map((row, index) => [row.key, index])),
    entries,
    entryPlaces: new Map(entries.map((index, place) => [rows[index]?.entryKey ?? "", place])),
  };
}

/** Return the active drag entries and their adjacent shown entries, skipping group headings. */
export function queueDragRows(
  rows: readonly QueueWindowRow[],
  keys: readonly string[],
  indexed = indexQueueRows(rows),
): number[] {
  const { entries, entryPlaces } = indexed;
  const result = new Set<number>();
  for (const key of keys) {
    const place = entryPlaces.get(key);
    if (place === undefined) continue;
    for (const index of entries.slice(Math.max(0, place - 1), place + 2)) result.add(index);
  }
  return [...result];
}

/** Keep visible rows, keyboard entry points, interaction targets, and their group headings. */
export function retainedQueueRows(
  rows: readonly QueueWindowRow[],
  visible: readonly number[],
  pins: readonly string[],
  dragKeys: readonly string[],
  indexed = indexQueueRows(rows),
): number[] {
  if (rows.length === 0) return [];
  const retained = new Set([
    0,
    rows.length - 1,
    ...visible,
    ...queueDragRows(rows, dragKeys, indexed),
  ]);
  for (const key of pins) {
    const index = indexed.byKey.get(key);
    if (index !== undefined) retained.add(index);
  }
  for (const index of [...retained]) {
    const group = rows[index]?.groupKey;
    if (group !== undefined) {
      const heading = indexed.byKey.get(group);
      if (heading !== undefined) retained.add(heading);
    }
  }
  return [...retained].filter((index) => index >= 0 && index < rows.length).sort((a, b) => a - b);
}
