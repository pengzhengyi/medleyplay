// cspell:ignore posinset
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { albumsOf } from "../library/views";
import { trackOf } from "../testing/server";
import { viewPropsOf } from "../testing/views";
import { AlbumGallery } from "./AlbumGallery";
import { AlbumPositions } from "./albumWindow";
import { LyricsAvailabilityProvider } from "./LyricsAvailabilityProvider";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A 960px gallery with six 160px cards per row; browser tests cover real CSS measurement. */
function measureSixColumnGallery() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(230);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains("album-sizing")) return new DOMRect(0, 0, 160, 70);
    const row = this.closest<HTMLElement>("[data-index]");
    return new DOMRect(0, Number(row?.dataset.index ?? 0) * 230, 960, 230);
  });
}

describe("album gallery reading mode", () => {
  it("updates lyrics-only context through an unchanged windowed gallery", () => {
    measureSixColumnGallery();
    const tracks = [trackOf(1, "Song", { artist: "Artist", album: "Album" })];
    const shown = (
      <AlbumGallery
        albums={albumsOf(tracks)}
        favorites={viewPropsOf().favorites}
        route="#/albums"
        positions={new AlbumPositions(1)}
      />
    );
    const { rerender } = render(
      <LyricsAvailabilityProvider tracks={tracks}>{shown}</LyricsAvailabilityProvider>,
    );
    const gallery = screen.getByRole("list", { name: "Albums" });
    const link = within(gallery).getByRole("link");
    expect(gallery).toHaveClass("album-window");
    expect(
      within(link).queryByRole("img", { name: "Album, All songs have lyrics" }),
    ).not.toBeInTheDocument();

    rerender(
      <LyricsAvailabilityProvider tracks={tracks.map((track) => ({ ...track, has_lyrics: true }))}>
        {shown}
      </LyricsAvailabilityProvider>,
    );

    expect(within(gallery).getByRole("link")).toBe(link);
    expect(within(link).getByRole("img", { name: "Album, All songs have lyrics" })).toBeVisible();
  });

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
    expect(screen.queryByRole("button", { name: /^Display:/u })).not.toBeInTheDocument();
  });

  describe("album gallery pending keyboard navigation", () => {
    it("coalesces repeated Tab requests at the last album before allowing native exit", () => {
      measureSixColumnGallery();
      const tracks = Array.from({ length: 120 }, (_, index) =>
        trackOf(index + 1, `Song ${String(index + 1)}`, {
          artist: "Artist",
          album: `Album ${String(index + 1).padStart(3, "0")}`,
        }),
      );
      render(
        <AlbumGallery
          albums={albumsOf(tracks)}
          favorites={viewPropsOf().favorites}
          route="#/albums"
          positions={new AlbumPositions(1)}
        />,
      );
      const list = screen.getByRole("list", { name: "Albums" });
      const items = within(list).getAllByRole("listitem");
      const beforeGap = items.find(
        (item, index) =>
          Number(items[index + 1]?.getAttribute("aria-posinset")) >
          Number(item.getAttribute("aria-posinset")) + 1,
      );
      if (beforeGap === undefined) throw new Error("The fixture must have an unmounted row");
      const link = within(beforeGap).getByRole("link");
      act(() => {
        link.focus();
      });
      let prevented = false;

      act(() => {
        for (let index = 0; index < 200; index++) {
          prevented = !fireEvent.keyDown(link, { key: "Tab", code: "Tab" });
        }
      });

      expect(prevented).toBe(true);
      const last = within(list).getByRole("link", { name: /Album 120/ });
      expect(last).toHaveFocus();
      expect(fireEvent.keyDown(last, { key: "Tab", code: "Tab" })).toBe(true);
    });

    it("discards a pending destination removed by a concurrent catalog update", async () => {
      measureSixColumnGallery();
      const tracks = Array.from({ length: 120 }, (_, index) =>
        trackOf(index + 1, `Song ${String(index + 1)}`, {
          artist: "Artist",
          album: `Album ${String(index + 1).padStart(3, "0")}`,
        }),
      );
      const props = {
        albums: albumsOf(tracks),
        favorites: viewPropsOf().favorites,
        route: "#/albums",
        positions: new AlbumPositions(1),
      };
      const { rerender } = render(<AlbumGallery {...props} />);
      const list = screen.getByRole("list", { name: "Albums" });
      const items = within(list).getAllByRole("listitem");
      const beforeGap = items.find(
        (item, index) =>
          Number(items[index + 1]?.getAttribute("aria-posinset")) >
          Number(item.getAttribute("aria-posinset")) + 1,
      );
      if (beforeGap === undefined) throw new Error("The fixture must have an unmounted row");
      const position = Number(beforeGap.getAttribute("aria-posinset"));
      const link = within(beforeGap).getByRole("link");
      act(() => {
        link.focus();
      });
      const updated = albumsOf(tracks.filter((track) => track.id !== position + 1));

      act(() => {
        fireEvent.keyDown(link, { key: "Tab", code: "Tab" });
        rerender(<AlbumGallery {...props} albums={updated} />);
      });

      expect(link).toHaveFocus();
      fireEvent.keyDown(link, { key: "Tab", code: "Tab" });
      await waitFor(() => {
        expect(
          within(list).getByRole("link", {
            name: new RegExp(`Album ${String(position + 2).padStart(3, "0")}`),
          }),
        ).toHaveFocus();
      });
    });
  });

  it("keeps the display button focused and saves the selected mode for the same route", async () => {
    measureSixColumnGallery();
    const positions = new AlbumPositions(1);
    const albums = albumsOf([trackOf(1, "Song", { artist: "A", album: "First" })]);
    const props = {
      albums,
      favorites: viewPropsOf().favorites,
      positions,
      route: "#/albums",
    };
    const view = render(<AlbumGallery {...props} />);
    const toggle = screen.getByRole("button", { name: "Display: Partial" });
    expect(toggle).toHaveAccessibleDescription(/browser Find and screen readers/);
    toggle.focus();
    const user = userEvent.setup();

    await user.keyboard("{Enter}");
    expect(screen.getByRole("menuitemradio", { name: "Partial", checked: true })).toBeVisible();
    await user.click(screen.getByRole("menuitemradio", { name: "All" }));

    expect(screen.getByRole("button", { name: "Display: All" })).toBe(toggle);
    await waitFor(() => {
      expect(toggle).toHaveFocus();
    });
    expect(positions.read("#/albums")?.all).toBe(true);
    view.unmount();
    render(<AlbumGallery {...props} />);
    expect(screen.getByRole("button", { name: "Display: All" })).toBeVisible();
  });
});
