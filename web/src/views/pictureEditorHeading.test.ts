import { describe, expect, it, vi } from "vitest";

import { pictureHeading } from "./pictureEditorHeading";

const picture = { of: "Night Drive", upload: vi.fn(), use: vi.fn() };
const album = { album: "Night Drive", artist: "The Lanterns" };

describe("the picture editor's heading", () => {
  it.each([
    ["an artist's photo", { kind: "photo", shown: "lanterns.jpg" }, "Replace the photo"],
    ["an artist with no photo", { kind: "photo", shown: null }, "Add a photo"],
    ["an album's cover", { kind: "cover", shown: "cover.jpg", album }, "Replace album cover"],
    ["an album with no cover", { kind: "cover", shown: undefined, album }, "Add album cover"],
    ["a song's cover, on no album", { kind: "cover", shown: "cover.jpg" }, "Replace the cover"],
    ["a song with no cover, on no album", { kind: "cover", shown: null }, "Add a cover"],
  ] as const)("names what it does for %s", (_, sources, heading) => {
    expect(pictureHeading({ ...picture, ...sources })).toBe(heading);
  });
});
