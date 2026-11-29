/** @file Checks the rows retained for queue navigation and dragging. */

import { describe, expect, it } from "vitest";

import { retainedQueueRows, type QueueWindowRow } from "./queueWindowRows";

const rows: readonly QueueWindowRow[] = [
  { key: "a", entryKey: "a" },
  { key: "group:b" },
  { key: "b", entryKey: "b", groupKey: "group:b" },
  { key: "c", entryKey: "c", groupKey: "group:b" },
  { key: "d", entryKey: "d" },
  { key: "e", entryKey: "e" },
  { key: "f", entryKey: "f" },
  { key: "g", entryKey: "g" },
];

describe("retained queue rows", () => {
  it("keeps native entry points and the focused song's heading in display order", () => {
    const retained = retainedQueueRows(rows, [4, 5], ["c"], []);

    expect(retained).toEqual([0, 1, 3, 4, 5, 7]);
  });

  it("keeps neighboring drag entries across headings without making distant pins targets", () => {
    const retained = retainedQueueRows(rows, [4, 5], ["a"], ["b"]);

    expect(retained).toEqual([0, 1, 2, 3, 4, 5, 7]);
  });

  it("ignores removed pins and handles an empty queue", () => {
    expect(retainedQueueRows(rows, [4], ["gone"], [])).toEqual([0, 4, 7]);
    expect(retainedQueueRows([], [], ["gone"], [])).toEqual([]);
  });
});
