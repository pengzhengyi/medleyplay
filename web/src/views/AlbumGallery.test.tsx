import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { albumsOf } from "../library/views";
import { trackOf } from "../testing/server";
import { viewPropsOf } from "../testing/views";
import { AlbumGallery } from "./AlbumGallery";
import { AlbumPositions } from "./albumWindow";

describe("album gallery reading mode", () => {
  it("keeps complete links available when measurement is unavailable", () => {
    const albums = albumsOf([
      trackOf(1, "First song", { artist: "A", album: "First" }),
      trackOf(2, "Last song", { artist: "B", album: "Last" }),
    ]);
    render(
      <AlbumGallery
        albums={albums}
        favorites={viewPropsOf().favorites}
        route="#/albums"
        positions={new AlbumPositions(1)}
      />,
    );

    const links = within(screen.getByRole("list", { name: "Albums" })).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "#/album?artist=A&name=First",
      "#/album?artist=B&name=Last",
    ]);
  });

  it("keeps the reading toggle stable and saves its mode for the same route", () => {
    const positions = new AlbumPositions(1);
    const albums = albumsOf([trackOf(1, "Song", { artist: "A", album: "First" })]);
    const props = {
      albums,
      favorites: viewPropsOf().favorites,
      positions,
      route: "#/albums",
    };
    const view = render(<AlbumGallery {...props} />);
    const toggle = screen.getByRole("button", { name: "Show all albums" });
    toggle.focus();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveFocus();
    expect(positions.read("#/albums")?.all).toBe(true);
    view.unmount();
    render(<AlbumGallery {...props} />);
    expect(screen.getByRole("button", { name: "Show all albums" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
