// cspell:ignore supercell
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { LYRICS_ENRICHER } from "../api";
import { artistIdOf, serve, trackOf } from "../testing/server";
import { TrackMenu, type TrackMenuActions } from "./TrackMenu";
import { DownloadDetails as DownloadDetailsPart } from "./parts";

/** The Download details dialog's code loads apart from the page's; these tests start once it is in. */
beforeAll(async () => {
  await DownloadDetailsPart.preload();
});

/** Melt by ryo, on the album Supercell, which is listed under its album artist, supercell. */
const MELT = trackOf(1, "Melt", { artist: "ryo", album: "Supercell", album_artist: "supercell" });

/** Renders the menu of `track`, which the server says the enrichers named in `findable` can find. */
function renderMenu(queueing = true, track = MELT, findable: readonly string[] = []) {
  const actions: TrackMenuActions = {
    onPlayNext: vi.fn(),
    onAdd: vi.fn(),
    onAddToPlaylist: vi.fn(),
    onEditDetails: vi.fn(),
    onMatchLyrics: vi.fn(),
    canFind: vi.fn<TrackMenuActions["canFind"]>((lookup) => findable.includes(lookup.enricher)),
    onFind: vi.fn(),
    onEditSongs: vi.fn(),
    onAddFile: vi.fn(),
    onSetKind: vi.fn(),
    onRate: vi.fn(),
  };
  const { rerender } = render(<TrackMenu track={track} actions={actions} queueing={queueing} />);
  return { ...actions, rerender };
}

const open = async () => {
  await userEvent.click(screen.getByRole("button", { name: "More actions for Melt" }));
  return screen.findByRole("menu");
};

afterEach(() => {
  history.replaceState(null, "", "/");
});

describe("a song's menu", () => {
  it("checks lookup eligibility only when opened, using the latest song and actions", async () => {
    const original = renderMenu();
    expect(original.canFind).not.toHaveBeenCalled();
    await open();
    expect(original.canFind).toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    const updated = { ...MELT, title: "Updated title" };
    const latest: TrackMenuActions = {
      ...original,
      canFind: vi.fn<TrackMenuActions["canFind"]>(
        (lookup) => lookup.enricher === "bilibili-details",
      ),
      onFind: vi.fn(),
    };

    original.rerender(<TrackMenu track={updated} actions={latest} queueing />);

    expect(latest.canFind).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "More actions for Updated title" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Find details online" }));
    expect(latest.onFind).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ enricher: "bilibili-details" }),
      updated,
    );
    expect(original.onFind).not.toHaveBeenCalled();
  });

  it("keeps Download details open after its menu item closes the menu", async () => {
    serve({ "GET /api/tracks/1/download": { status: 404 } });
    renderMenu(true, { ...MELT, site: "bilibili" });
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Download details" }));

    const dialog = screen.getByRole("dialog", { name: "Download details" });
    expect(
      await within(dialog).findByText("Only the requester or an admin can see this trace."),
    ).toBeVisible();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(dialog).toBeVisible();
  });

  it("marks a song as an album, for one whose Kind was guessed wrong", async () => {
    const actions = renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Mark as album" }));

    expect(actions.onSetKind).toHaveBeenCalledWith(MELT, "album");
  });

  it("marks an album as a song", async () => {
    const album = { ...MELT, kind: "album" as const, kind_reason: "length" as const };
    const actions = renderMenu(true, album);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Mark as song" }));

    expect(actions.onSetKind).toHaveBeenCalledWith(album, "song");
  });

  it("offers the matching window instead of a separate background lyrics lookup", async () => {
    const actions = renderMenu(true, MELT, [LYRICS_ENRICHER]);
    const opener = screen.getByRole("button", { name: "More actions for Melt" });
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Match lyrics…" }));

    expect(actions.onMatchLyrics).toHaveBeenCalledExactlyOnceWith(MELT, opener);
    expect(actions.onFind).not.toHaveBeenCalled();
    await open();
    expect(screen.queryByRole("menuitem", { name: "Find lyrics" })).toBeNull();
  });

  it("does not offer to match an album file without a current song", async () => {
    renderMenu(true, { ...MELT, kind: "album", kind_reason: "named" });

    await open();

    expect(screen.queryByRole("menuitem", { name: "Match lyrics…" })).toBeNull();
  });

  it("does not offer manual replacement for a joined Bilibili album", async () => {
    renderMenu(true, { ...MELT, site: "bilibili", kind: "album", joined: true });

    await open();

    expect(screen.queryByRole("menuitem", { name: "Add the file yourself…" })).toBeNull();
  });

  it.each([
    [
      "a file split into songs",
      { split: true, kind: "album" as const, kind_reason: "split" as const },
    ],
    ["a song of a split file", { segment_of: 9, kind_reason: "segment" as const }],
  ])("offers no other Kind for %s, which its split settles", async (_, change) => {
    renderMenu(true, { ...MELT, ...change });

    await open();

    expect(screen.queryByRole("menuitem", { name: /^Mark as/ })).not.toBeInTheDocument();
  });

  it("holds its less frequent actions, each an icon and words", async () => {
    renderMenu();

    await open();

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Play next",
      "Add to queue",
      "Show in Library",
      "Go to artist",
      "Go to album",
      "Open on RYM",
      "Rate",
      "Add to playlist…",
      "Match lyrics…",
      "Edit details…",
      "Mark as album",
      "Split into songs…",
    ]);
  });

  it("offers to find the details online for a Track that can be looked up, after Edit details", async () => {
    renderMenu(true, MELT, ["bilibili-details"]);

    await open();

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Play next",
      "Add to queue",
      "Show in Library",
      "Go to artist",
      "Go to album",
      "Open on RYM",
      "Rate",
      "Add to playlist…",
      "Match lyrics…",
      "Edit details…",
      "Find details online",
      "Mark as album",
      "Split into songs…",
    ]);
  });

  it("asks for the Track's details when Find details online is chosen", async () => {
    const actions = renderMenu(true, MELT, ["bilibili-details"]);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Find details online" }));

    expect(actions.onFind).toHaveBeenCalledWith(
      expect.objectContaining({ enricher: "bilibili-details", label: "Find details online" }),
      MELT,
    );
  });

  it("leaves out Find details online for a Track that can't be looked up", async () => {
    renderMenu(true, MELT, []);

    await open();

    expect(screen.queryByRole("menuitem", { name: "Find details online" })).toBeNull();
  });

  it("offers Find on MusicBrainz for a Track that can be found there, after Edit details", async () => {
    renderMenu(true, MELT, ["musicbrainz"]);

    await open();

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Play next",
      "Add to queue",
      "Show in Library",
      "Go to artist",
      "Go to album",
      "Open on RYM",
      "Rate",
      "Add to playlist…",
      "Match lyrics…",
      "Edit details…",
      "Find on MusicBrainz",
      "Mark as album",
      "Split into songs…",
    ]);
  });

  it("asks MusicBrainz about the Track when Find on MusicBrainz is chosen", async () => {
    const actions = renderMenu(true, MELT, ["musicbrainz"]);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Find on MusicBrainz" }));

    expect(actions.onFind).toHaveBeenCalledWith(
      expect.objectContaining({ enricher: "musicbrainz", label: "Find on MusicBrainz" }),
      MELT,
    );
  });

  it("offers both lookups when both can find the Track, details online first", async () => {
    renderMenu(true, MELT, ["musicbrainz", "bilibili-details"]);

    await open();

    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    const edit = items.indexOf("Edit details…");
    expect(items.slice(edit, edit + 3)).toEqual([
      "Edit details…",
      "Find details online",
      "Find on MusicBrainz",
    ]);
  });

  it("offers Suggest details with AI for a Track the AI can be asked about, after Edit details", async () => {
    renderMenu(true, MELT, ["ai-details"]);

    await open();

    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Play next",
      "Add to queue",
      "Show in Library",
      "Go to artist",
      "Go to album",
      "Open on RYM",
      "Rate",
      "Add to playlist…",
      "Match lyrics…",
      "Edit details…",
      "Suggest details with AI",
      "Mark as album",
      "Split into songs…",
    ]);
  });

  it("asks the AI about the Track when Suggest details with AI is chosen", async () => {
    const actions = renderMenu(true, MELT, ["ai-details"]);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Suggest details with AI" }));

    expect(actions.onFind).toHaveBeenCalledWith(
      expect.objectContaining({ enricher: "ai-details", label: "Suggest details with AI" }),
      MELT,
    );
  });

  it("leaves out Suggest details with AI for a Track the AI can't be asked about", async () => {
    renderMenu(true, MELT, ["bilibili-details", "musicbrainz"]);

    await open();

    expect(screen.queryByRole("menuitem", { name: "Suggest details with AI" })).toBeNull();
  });

  it("leaves out queueing for the song playing", async () => {
    renderMenu(false);

    await open();

    expect(screen.queryByRole("menuitem", { name: "Play next" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Go to album" })).toBeInTheDocument();
  });

  it("shows the song in the Library, scrolled to and lit", async () => {
    renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Show in Library" }));

    expect(location.hash).toBe("#/library?focus=1");
  });

  it("rates the song from its menu, from five stars to none", async () => {
    const actions = renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Rate" }));
    const stars = await screen.findAllByRole("menuitemradio");

    expect(stars.map((star) => star.getAttribute("aria-label"))).toEqual([
      "5 stars",
      "4 stars",
      "3 stars",
      "2 stars",
      "1 star",
      "No rating",
    ]);
    expect(screen.getByRole("menuitemradio", { name: "No rating" })).toBeChecked();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "4 stars" }));
    expect(actions.onRate).toHaveBeenCalledWith(MELT, 4);
  });

  it("clears a song's rating from its menu", async () => {
    const rated = { ...MELT, rating: 3 };
    const actions = renderMenu(true, rated);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Rate, 3 stars" }));
    expect(await screen.findByRole("menuitemradio", { name: "3 stars" })).toBeChecked();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "No rating" }));

    expect(actions.onRate).toHaveBeenCalledWith(rated, null);
  });

  it("goes to the song's artist, by the Library's artist its name is", async () => {
    renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Go to artist" }));

    expect(location.hash).toBe(`#/artist?id=${artistIdOf("ryo")}&name=ryo`);
  });

  it("goes to the song's album, under its album artist", async () => {
    renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Go to album" }));

    expect(location.hash).toBe("#/album?artist=supercell&name=Supercell");
  });

  it("searches Rate Your Music for the song in a new tab, which medleyplay never reads", async () => {
    renderMenu();

    await open();

    const link = screen.getByRole("menuitem", { name: "Open on RYM" });
    expect(link).toHaveAttribute("href", "https://rateyourmusic.com/search?searchterm=ryo+Melt");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("opens the video a Track came from in a new tab", async () => {
    renderMenu(true, { ...MELT, video: "https://www.bilibili.com/video/BV1dm4y1s7ak" });

    await open();

    const link = screen.getByRole("menuitem", { name: "Open on Bilibili" });
    expect(link).toHaveAttribute("href", "https://www.bilibili.com/video/BV1dm4y1s7ak");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("offers no video for a Track that came from none", async () => {
    renderMenu();

    await open();

    expect(screen.queryByRole("menuitem", { name: /^Open on Bilibili/ })).not.toBeInTheDocument();
  });

  it("searches Rate Your Music for an album by its album artist and name", async () => {
    renderMenu(true, { ...MELT, kind: "album", kind_reason: "named" });

    await open();

    expect(screen.getByRole("menuitem", { name: "Open on RYM" })).toHaveAttribute(
      "href",
      "https://rateyourmusic.com/search?searchterm=supercell+Supercell",
    );
  });

  it.each([
    ["Play next", "onPlayNext"],
    ["Add to queue", "onAdd"],
    ["Add to playlist…", "onAddToPlaylist"],
    ["Edit details…", "onEditDetails"],
    ["Split into songs…", "onEditSongs"],
  ] as const)("%s acts on the song, and closes the menu", async (item, action) => {
    const actions = renderMenu();
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: item }));

    expect(actions[action]).toHaveBeenCalledExactlyOnceWith(MELT);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("opens from the keyboard, moves with the arrows, and acts with Enter", async () => {
    const actions = renderMenu();
    screen.getByRole("button", { name: "More actions for Melt" }).focus();

    await userEvent.keyboard("{Enter}");
    await screen.findByRole("menu");
    await userEvent.keyboard("{ArrowDown}{Enter}");

    expect(actions.onAdd).toHaveBeenCalledExactlyOnceWith(MELT);
  });

  it("closes on Escape, giving focus back to its button", async () => {
    renderMenu();
    await open();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "More actions for Melt" })).toHaveFocus();
  });
});

describe("a song's menu for a song inside a longer file", () => {
  it("edits the songs of its file", async () => {
    const actions = renderMenu(true, trackOf(1, "Melt", { segment_of: 104 }));
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Edit songs…" }));

    expect(actions.onEditSongs).toHaveBeenCalledOnce();
  });
});

describe("a song's menu for a file already split", () => {
  it("edits its songs", async () => {
    renderMenu(true, trackOf(1, "Melt", { split: true }));
    await open();

    expect(screen.getByRole("menuitem", { name: "Edit songs…" })).toBeInTheDocument();
  });
});

describe("a song's menu for a Track downloaded from a site", () => {
  const FROM_SITE = trackOf(1, "Melt", { site: "bilibili" });

  it("offers to add the file yourself, last", async () => {
    renderMenu(true, FROM_SITE);

    await open();

    expect(screen.getAllByRole("menuitem").at(-1)).toHaveTextContent("Add the file yourself…");
  });

  it("adds the file of the song, and closes the menu", async () => {
    const actions = renderMenu(true, FROM_SITE);
    await open();

    await userEvent.click(screen.getByRole("menuitem", { name: "Add the file yourself…" }));

    expect(actions.onAddFile).toHaveBeenCalledExactlyOnceWith(FROM_SITE);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("offers nothing of the kind for a Track from a Library", async () => {
    renderMenu();

    await open();

    expect(screen.queryByRole("menuitem", { name: "Add the file yourself…" })).toBeNull();
  });
});
