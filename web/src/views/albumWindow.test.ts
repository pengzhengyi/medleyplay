// cspell:ignore Ｍｅｌｔ
import { describe, expect, it } from "vitest";

import {
  AlbumPositions,
  albumColumns,
  albumIdentity,
  anchorIndex,
  retainedRows,
} from "./albumWindow";

describe("album window", () => {
  it("keeps boundary and focused rows in order without filling the gaps", () => {
    expect(retainedRows([20, 21, 22], 100, [21, 80])).toEqual([0, 20, 21, 22, 80, 99]);
    expect(retainedRows([0, 1], 2, [-1, 5])).toEqual([0, 1]);
    expect(retainedRows([], 0, [])).toEqual([]);
  });

  it("fits columns with gaps and preserves a column on a narrow screen", () => {
    expect(albumColumns(504, 160, 12)).toBe(3);
    expect(albumColumns(503, 160, 12)).toBe(2);
    expect(albumColumns(504, 200, 12)).toBe(2);
    expect(albumColumns(100, 160, 12)).toBe(1);
  });

  it("uses catalog grouping identity without trimming musical names", () => {
    expect(albumIdentity({ artist: "RYO", name: "Ｍｅｌｔ" })).toBe(
      albumIdentity({ artist: "ryo", name: "Melt" }),
    );
    expect(albumIdentity({ artist: "ryo ", name: "Melt" })).not.toBe(
      albumIdentity({ artist: "ryo", name: "Melt" }),
    );
  });

  it("finds a moved album by identity and only uses the old index after deletion", () => {
    const anchor = { key: "b", index: 1, offset: 12 };

    expect(anchorIndex(["c", "a", "b"], anchor)).toBe(2);
    expect(anchorIndex(["c", "a"], anchor)).toBe(1);
    expect(anchorIndex(["c"], anchor)).toBe(0);
    expect(anchorIndex([], anchor)).toBe(-1);
  });
});

describe("album positions", () => {
  it("keeps filtered routes independent and replaces an existing position", () => {
    const positions = new AlbumPositions(1);
    const unfiltered = { anchor: { key: "a", index: 10, offset: 4 }, all: false };
    const filtered = { anchor: { key: "b", index: 2, offset: 8 }, all: true };

    positions.save("#/albums", unfiltered);
    positions.save("#/albums?artist=ryo", filtered);
    positions.save("#/albums", { ...unfiltered, all: true });

    expect(positions.read("#/albums")).toEqual({ ...unfiltered, all: true });
    expect(positions.read("#/albums?artist=ryo")).toEqual(filtered);
    expect(positions.read("#/albums?artist=other")).toBeUndefined();
  });

  it("forgets the least recently saved route when the bounded memory fills", () => {
    const positions = new AlbumPositions(1);
    const position = { anchor: { key: "a", index: 0, offset: 0 }, all: false };
    for (let index = 0; index < 8; index++) {
      positions.save(String(index), position);
    }

    positions.save("0", { ...position, all: true });
    positions.save("8", position);

    expect(positions.read("1")).toBeUndefined();
    expect(positions.read("0")?.all).toBe(true);
    expect(positions.read("8")).toEqual(position);
    expect(new AlbumPositions(2).read("0")).toBeUndefined();
  });
});
