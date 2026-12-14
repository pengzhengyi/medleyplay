// cspell:ignore supercell ｍｅｌｔ
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type Track, coverUrl } from "../api";
import { App } from "../App";
import { NO_LINKS, linksOf } from "../library/artistLinks";
import { albumKey } from "../library/favoriteGroups";
import { albumUnit } from "../library/playOrder";
import { hrefOf, useRoute } from "../routes";
import { FakeEventSource, stream } from "../testing/events";
import {
  ALICE,
  OTHER_JAY,
  type Routes,
  albumCoversOf,
  artistIdOf,
  artistNameOf,
  detailsOf,
  downloadOf,
  downloadUnderWayOf,
  favoritesPlaylistOf,
  knownArtistOf,
  lyricsFoundOf,
  lyricsOf,
  lyricsOptionOf,
  lookupOf,
  playlistOf,
  serve,
  signedIn,
  trackOf,
  twoJaysNames,
  twoJaysSongs,
} from "../testing/server";
import { trackActionsOf, viewPropsOf } from "../testing/views";
import { LanguageSelect } from "./LanguageSelect";
import { LyricsAvailabilityProvider } from "./LyricsAvailabilityProvider";
import { SettingsView as SettingsPart, PictureEditor as PictureEditorPart } from "./parts";
import { CurrentView } from "./Views";

/** The picture editor's code loads apart from the page's; these tests start once it is in. */
beforeAll(async () => {
  await PictureEditorPart.preload();
});

/**
 * A Library of three Tracks and one Playlist:
 *
 * | Title     | Artist   | Album    | Album artist | Favorite | Downloaded |
 * | --------- | -------- | -------- | ------------ | -------- | ---------- |
 * | Melt      | ryo      | Supercell |             | yes      |            |
 * | Shiver    | ryo      | Supercell |             |          | yes        |
 * | クジラ     | ルワン    | 空想      | Various     |          |            |
 *
 * The Playlist *Mornings* holds Shiver, then Melt, then Shiver again, after the
 * Favorites the server keeps.
 */
const LIBRARY = [
  trackOf(1, "Melt", { artist: "ryo", album: "Supercell", favorite: true }),
  trackOf(2, "Shiver", { artist: "ryo", album: "Supercell", downloaded: true }),
  trackOf(3, "クジラ", { artist: "ルワン", album: "空想", album_artist: "Various" }),
];

function enableAlbumWindowing() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
}

/** `LIBRARY`, with *Supercell*'s songs showing its cover, named `supercell`. */
function withCovers(): Track[] {
  return LIBRARY.map((track) =>
    track.album === "Supercell" ? { ...track, cover: "supercell" } : track,
  );
}

/** The routes of a server with the Bilibili plugin on, holding `LIBRARY`. */
function withBilibili(): Routes {
  return signedIn(LIBRARY, [favoritesPlaylistOf([1])], {
    multiple_accounts: false,
    providers: { source_resolver: ["bilibili"] },
    ai_set_up: false,
  });
}

/** What is read beside the songs: once they are in, and whenever the Library may change. */
const SIDE_READS: ReadonlySet<string> = new Set([
  "GET /api/artist-names",
  "GET /api/names-to-tidy",
  "GET /api/split-offers",
  "GET /api/artist-splits",
  "GET /api/shared-names",
  "GET /api/artist-photos/missing",
]);

function open(
  hash: string,
  routes: Routes = signedIn(LIBRARY, [
    favoritesPlaylistOf([1]),
    playlistOf("p1", "Mornings", [2, 1, 2]),
  ]),
) {
  history.replaceState(null, "", `/${hash}`);
  const served = serve(routes);
  render(<App />);
  return served;
}

describe("Library catalog-derived content", () => {
  it("updates page picture hints with the queue, catalog, and artist links", () => {
    const tracks = [
      trackOf(1, "First", { artist: "A", cover: "lookahead-a" }),
      trackOf(2, "Second", { artist: "B", cover: "lookahead-b" }),
      trackOf(3, "Third", { artist: "C", cover: "lookahead-c" }),
    ];
    const props = viewPropsOf({ tracks, links: NO_LINKS, playingId: 1, nextId: 2 });
    const view = render(<CurrentView {...props} />);
    const pictures = () =>
      [...document.querySelectorAll('link[rel="prefetch"][as="image"]')]
        .map((link) => link.getAttribute("href"))
        .filter((href) => href?.includes("lookahead-"));
    expect(pictures()).toEqual([
      coverUrl("lookahead-a", "medium"),
      coverUrl("lookahead-b", "medium"),
    ]);

    view.rerender(<CurrentView {...props} playingId={2} nextId={3} />);

    expect(pictures()).toEqual([
      coverUrl("lookahead-b", "medium"),
      coverUrl("lookahead-c", "medium"),
    ]);
    const changed = tracks.map((track) =>
      track.id === 3 ? { ...track, cover: "lookahead-new-c" } : track,
    );
    view.rerender(<CurrentView {...props} tracks={changed} playingId={2} nextId={3} />);
    expect(pictures()).toEqual([
      coverUrl("lookahead-b", "medium"),
      coverUrl("lookahead-new-c", "medium"),
    ]);
    view.rerender(
      <CurrentView
        {...props}
        tracks={changed}
        links={{ ...NO_LINKS, photoOf: (group) => (group === "c" ? "lookahead-photo" : null) }}
        playingId={2}
        nextId={3}
      />,
    );
    expect(pictures()).toEqual([
      coverUrl("lookahead-b", "medium"),
      coverUrl("lookahead-new-c", "medium"),
      coverUrl("lookahead-photo", "medium"),
    ]);
  });

  it("refreshes header totals when the catalog or language changes", async () => {
    const first = trackOf(1, "First", { duration_ms: 60_000 });
    const second = trackOf(2, "Second", { duration_ms: 120_000 });
    const props = viewPropsOf({ tracks: [first] });
    const view = render(<CurrentView {...props} />);
    render(<LanguageSelect />);
    const language = screen.getByRole("combobox", { name: "Language" });
    const header = screen.getByRole("heading", { name: "Library", level: 2 }).closest("header");
    expect(header).toHaveTextContent("1 song, 1 min");

    view.rerender(<CurrentView {...props} tracks={[first, second]} />);

    expect(header).toHaveTextContent("2 songs, 3 min");
    try {
      await userEvent.selectOptions(language, "zh-Hans");
      expect(header).toHaveTextContent("2 首歌曲，3 分钟");
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });

  it("updates a split file's album link when the album gains or loses songs", () => {
    const file = trackOf(1, "File", { split: true, kind: "album" });
    const child = trackOf(2, "Song", { segment_of: 1 });
    const props = viewPropsOf({ tracks: [file] });
    const view = render(<CurrentView {...props} />);
    expect(screen.queryByRole("link", { name: "Blue" })).toBeNull();

    view.rerender(<CurrentView {...props} tracks={[file, child]} />);

    expect(screen.getByRole("link", { name: "Blue" })).toBeVisible();
    view.rerender(<CurrentView {...props} tracks={[file]} />);
    expect(screen.queryByRole("link", { name: "Blue" })).toBeNull();
  });
});

describe("matching lyrics from a song menu", () => {
  it("searches and shows a permitted AI pick from an album row without saving automatically", async () => {
    const option = lyricsOptionOf({ title: "Melt", text: "Here comes the morning" });
    const searches: unknown[] = [];
    const saves: unknown[] = [];
    let picked = false;
    const { calls } = open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(LIBRARY),
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: "direct", revision: 1 } },
      "GET /api/tracks/1/details": { body: detailsOf(1, { title: "Melt" }) },
      "GET /api/tracks/1/lyrics": { body: null },
      "GET /api/tracks/1/lyrics/found": () => ({
        body:
          searches.length === 0
            ? lyricsFoundOf([], { found_at: null })
            : lyricsFoundOf([option], {
                may_choose: !picked,
                pick: picked
                  ? {
                      option: 0,
                      why: "Exact title and artist",
                      model: "test-model",
                      host: "test.invalid",
                      at: "2026-11-19T12:00:01Z",
                    }
                  : null,
              }),
      }),
      "POST /api/tracks/1/lyrics/find": (body) => {
        searches.push(body);
        return { status: 202, body: null };
      },
      "POST /api/tracks/1/lyrics/choose": () => {
        picked = true;
        return { status: 202, body: null };
      },
      "PUT /api/tracks/1/lyrics": (body) => {
        saves.push(body);
        return { body: lyricsOf({ text: option.text, origin: "household" }) };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for Melt" }));

    await user.click(await screen.findByRole("menuitem", { name: "Match lyrics…" }));

    const lyrics = within(await screen.findByRole("dialog", { name: "Lyrics" }));
    expect(await lyrics.findByText("AI pick")).toBeVisible();
    expect(searches).toEqual([{ title: "Melt", artist: "ryo" }]);
    expect(calls.filter((call) => call === "POST /api/tracks/1/lyrics/choose")).toHaveLength(1);
    expect(saves).toEqual([]);
    await user.click(lyrics.getByRole("button", { name: "Use" }));
    expect(saves).toEqual([]);
    await user.click(lyrics.getByRole("button", { name: "Save lyrics" }));
    expect(saves).toEqual([{ text: option.text, instrumental: false }]);
  });
});

const songs = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => row.querySelector("button.title")?.textContent);

afterEach(() => {
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("album contents stay current", () => {
  it.each([
    ["its name and artist change", "New record", "New artist"],
    ["only the name's capitalization changes", "SUPERCELL", "ryo"],
  ])("replaces the open album address when %s", async (_, name, artist) => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const old = hrefOf({ view: "album", artist: "ryo", name: "Supercell" });
    let catalog = LIBRARY;
    open(old, {
      ...signedIn(catalog),
      "GET /api/tracks": () => ({ body: catalog }),
    });
    await screen.findByRole("button", { name: "Melt" });
    const historyLength = history.length;

    catalog = LIBRARY.map((track) =>
      track.album === "Supercell" ? { ...track, album: name, album_artist: artist } : track,
    );
    act(() => {
      stream().send("tracks");
    });

    await expect.poll(() => location.hash).toBe(hrefOf({ view: "album", artist, name }));
    expect(screen.getByRole("heading", { name })).toBeVisible();
    expect(songs()).toEqual(["Melt", "Shiver"]);
    expect(history.length).toBe(historyLength);
  });

  it("keeps an album with songs remaining and returns to Albums when its last songs split between groups", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const old = hrefOf({ view: "album", artist: "ryo", name: "Supercell" });
    let catalog = [...LIBRARY, trackOf(4, "Evening", { artist: "ryo", album: "Supercell" })];
    open(old, {
      ...signedIn(catalog),
      "GET /api/tracks": () => ({ body: catalog }),
    });
    await screen.findByRole("button", { name: "Melt" });

    catalog = catalog.map((track) =>
      track.id === 1 ? { ...track, album: "First collection" } : track,
    );
    act(() => {
      stream().send("tracks");
    });
    await waitFor(() => {
      expect(songs()).toEqual(["Shiver", "Evening"]);
    });
    expect(location.hash).toBe(old);

    catalog = catalog.map((track) =>
      track.id === 2 || track.id === 4
        ? { ...track, album: track.id === 2 ? "Second collection" : "Live collection" }
        : track,
    );
    act(() => {
      stream().send("tracks");
    });

    expect(await screen.findByRole("heading", { name: "Albums" })).toBeVisible();
    expect(location.hash).toBe("#/albums");
  });

  it("follows the saved album as shown by the server when clearing a shared name", async () => {
    const user = userEvent.setup();
    let catalog = LIBRARY;
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(catalog),
      "GET /api/tracks": () => ({ body: catalog }),
      "POST /api/tracks/details": () => {
        catalog = catalog.map((track) =>
          track.album === "Supercell" ? { ...track, album: "Original recordings" } : track,
        );
        return { body: { changed: 2 } };
      },
    });

    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const editor = within(screen.getByRole("dialog", { name: "Edit album" }));
    await user.clear(editor.getByRole("textbox", { name: "Album" }));

    await user.click(editor.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("heading", { name: "Original recordings" })).toBeVisible();
    expect(location.hash).toBe(
      hrefOf({ view: "album", artist: "ryo", name: "Original recordings" }),
    );
  });

  it.each([
    { nameField: "Album", changes: { album: "春风" }, tag: "春風", title: "錄音" },
    { nameField: "Title", changes: { title: "春风" }, tag: "", title: "春風" },
  ])("simplifies the file-backed album name in its $nameField field", async (example) => {
    const oldName = "春風";
    const file = trackOf(7, example.title, {
      artist: "Trio",
      album: example.tag,
      kind: "album",
      split: true,
    });
    const song = trackOf(8, "Opening", { artist: "Trio", album: oldName, segment_of: 7 });
    let saved = false;
    const writes: unknown[] = [];
    open(hrefOf({ view: "album", artist: "Trio", name: oldName }), {
      ...signedIn([file, song]),
      "GET /api/tracks": () => ({
        body: saved
          ? [
              { ...file, ...example.changes },
              { ...song, album: "春风" },
            ]
          : [file, song],
      }),
      "GET /api/tracks/7/details": () => ({
        body: {
          ...detailsOf(7, saved ? example.changes : {}, {
            files: { title: file.title, album: file.album, artist: file.artist },
          }),
          kind: { value: "album", reason: "split" },
        },
      }),
      "POST /api/tracks/details": (body) => {
        writes.push(body);
        saved = true;
        return { body: { changed: 1 } };
      },
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const editor = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await editor.findByRole("button", { name: "Convert to Simplified Chinese" }));

    expect(editor.getByRole("textbox", { name: example.nameField })).toHaveValue("春风");
    const otherField = example.nameField === "Album" ? { title: "Different recording" } : {};
    if (example.nameField === "Album") {
      const title = editor.getByRole("textbox", { name: "Title" });
      await user.clear(title);
      await user.type(title, "Different recording");
    }
    expect(writes).toEqual([]);
    await user.click(editor.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { name: "春风" })).toBeInTheDocument();
    expect(writes).toEqual([
      {
        track_ids: [7],
        values: { ...example.changes, ...otherField },
        album_correction: {
          name: oldName,
          artist: "Trio",
          members: [8],
          field: example.nameField.toLowerCase(),
          file: true,
        },
      },
    ]);
    await waitFor(() => {
      expect(editor.queryByRole("button", { name: "Undo conversion" })).not.toBeInTheDocument();
    });
  });

  it("does not start album name conversion for a page naming a different album than its source file", async () => {
    const file = trackOf(7, "Recording", {
      artist: "Trio",
      album: "春風",
      kind: "album",
      split: true,
    });
    const song = trackOf(8, "Opening", { artist: "Trio", album: "Encore", segment_of: 7 });
    const onEditDetails = vi.fn();
    render(
      <CurrentView
        {...viewPropsOf({
          tracks: [file, song],
          route: { view: "album", artist: "Trio", name: "Encore" },
          actions: trackActionsOf({ onEditDetails }),
        })}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Edit details" }));

    expect(onEditDetails).toHaveBeenCalledExactlyOnceWith(file);
  });

  it("offers to correct the title of an unsplit album file without an album tag", async () => {
    const file = trackOf(7, "春風", { artist: "Trio", album: "", kind: "album" });
    const onEditDetails = vi.fn();
    render(
      <CurrentView
        {...viewPropsOf({
          tracks: [file],
          route: { view: "album", artist: "Trio", name: "" },
          actions: trackActionsOf({ onEditDetails }),
        })}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Edit details" }));

    expect(onEditDetails).toHaveBeenCalledExactlyOnceWith(file, undefined, {
      name: "春風",
      artist: "Trio",
      members: [7],
    });
  });

  it("remembers the display mode independently for an artist-filtered Albums route", async () => {
    enableAlbumWindowing();
    const props = viewPropsOf({ route: { view: "albums" }, tracks: LIBRARY });
    const { rerender } = render(<CurrentView {...props} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Display: Partial" }));
    await user.click(screen.getByRole("menuitemradio", { name: "All" }));

    rerender(<CurrentView {...props} route={{ view: "albums", artist: "ryo" }} />);
    expect(screen.getByRole("button", { name: "Display: Partial" })).toBeVisible();
    rerender(<CurrentView {...props} />);

    expect(screen.getByRole("button", { name: "Display: All" })).toBeVisible();
  });

  it("resets the full-list display mode when the Account changes on the same route", async () => {
    enableAlbumWindowing();
    const props = viewPropsOf({ route: { view: "albums" }, tracks: LIBRARY, accountId: 1 });
    const { rerender } = render(<CurrentView {...props} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Display: Partial" }));
    await user.click(screen.getByRole("menuitemradio", { name: "All" }));
    expect(screen.getByRole("button", { name: "Display: All" })).toBeVisible();

    rerender(<CurrentView {...props} accountId={2} />);

    expect(screen.getByRole("button", { name: "Display: Partial" })).toBeVisible();
  });

  it("focuses the Albums heading when the focused final album disappears", async () => {
    const props = viewPropsOf({
      route: { view: "albums" },
      tracks: [trackOf(1, "Melt", { artist: "ryo", album: "Supercell" })],
    });
    const { rerender } = render(<CurrentView {...props} />);
    within(screen.getByRole("list", { name: "Albums" }))
      .getByRole("link")
      .focus();

    rerender(<CurrentView {...props} tracks={[]} />);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Albums" })).toHaveFocus();
    });
  });

  it.each(["albums", "search"] as const)(
    "updates metadata, covers and favorites in the mounted %s gallery",
    async (view) => {
      const props = viewPropsOf({
        route: view === "albums" ? { view } : { view, query: "kind:albums" },
        tracks: LIBRARY,
      });
      const { rerender } = render(<CurrentView {...props} />);
      const gallery = await screen.findByRole("list", { name: "Albums" });
      expect(within(gallery).getByRole("link", { name: /Supercell/ })).toBeVisible();
      const updated = LIBRARY.map((track) =>
        track.album === "Supercell"
          ? { ...track, album: "New record", album_artist: "New artist", cover: "new-cover" }
          : track,
      );

      rerender(<CurrentView {...props} tracks={updated} />);

      const album = await within(gallery).findByRole("link", { name: /New record/ });
      expect(album).toHaveAttribute(
        "href",
        hrefOf({ view: "album", artist: "New artist", name: "New record" }),
      );
      expect(album.querySelector(".cover img")).toHaveAttribute(
        "src",
        "/api/covers/new-cover?size=medium&recipe=2",
      );
      expect(album.closest("li")).not.toHaveClass("favorite");
      expect(within(gallery).queryByRole("link", { name: /Supercell/ })).not.toBeInTheDocument();
      expect(within(gallery).getAllByRole("link")).toHaveLength(2);

      rerender(
        <CurrentView
          {...props}
          tracks={updated}
          favorites={{
            ...props.favorites,
            albums: new Set([albumKey("New artist", "New record")]),
          }}
        />,
      );

      expect(album.closest("li")).toHaveClass("favorite");
      expect(within(album).getByTitle("Favorite")).toBeVisible();
      rerender(<CurrentView {...props} tracks={updated} />);
      expect(album.closest("li")).not.toHaveClass("favorite");
      expect(within(album).queryByTitle("Favorite")).not.toBeInTheDocument();
    },
  );

  it("refreshes album lyrics through context while the view props stay unchanged", () => {
    const props = viewPropsOf({ route: { view: "albums" }, tracks: LIBRARY });
    const shown = <CurrentView {...props} />;
    const { rerender } = render(
      <LyricsAvailabilityProvider tracks={LIBRARY}>{shown}</LyricsAvailabilityProvider>,
    );
    expect(screen.queryByRole("img", { name: /All songs have lyrics/ })).not.toBeInTheDocument();
    const complete = LIBRARY.map((track) => ({
      ...track,
      has_lyrics: track.album === "Supercell",
    }));

    rerender(<LyricsAvailabilityProvider tracks={complete}>{shown}</LyricsAvailabilityProvider>);

    expect(screen.getByRole("img", { name: "Album, All songs have lyrics" })).toBeVisible();
    rerender(<LyricsAvailabilityProvider tracks={LIBRARY}>{shown}</LyricsAvailabilityProvider>);
    expect(screen.queryByRole("img", { name: /All songs have lyrics/ })).not.toBeInTheDocument();
  });

  it("uses current actions and availability for Play and Shuffle without hiding albums", async () => {
    const props = viewPropsOf({ route: { view: "albums" }, tracks: LIBRARY });
    const { rerender } = render(<CurrentView {...props} />);
    const current = trackActionsOf();

    rerender(<CurrentView {...props} actions={current} />);
    await userEvent.click(screen.getByRole("button", { name: "Play every album" }));

    expect(current.onPlayAll).toHaveBeenLastCalledWith(LIBRARY, false, albumUnit);
    expect(props.actions.onPlayAll).not.toHaveBeenCalled();
    const available = LIBRARY.map((track) => ({
      ...track,
      availability: track.id === 2 ? ("ok" as const) : ("missing" as const),
    }));
    rerender(<CurrentView {...props} actions={current} tracks={available} />);
    await userEvent.click(screen.getByRole("button", { name: "Shuffle the albums" }));
    expect(current.onPlayAll).toHaveBeenLastCalledWith([available[1]], true, albumUnit);
    rerender(
      <CurrentView
        {...props}
        actions={current}
        tracks={available.map((track) => ({ ...track, availability: "missing" }))}
      />,
    );
    expect(screen.getByRole("button", { name: "Play every album" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Shuffle the albums" })).toBeDisabled();
    expect(within(screen.getByRole("list", { name: "Albums" })).getAllByRole("link")).toHaveLength(
      2,
    );
  });

  it("updates the mounted album list for changing and cleared search terms", async () => {
    const props = viewPropsOf({
      route: { view: "search", query: "kind:albums album:Supercell" },
      tracks: LIBRARY,
    });
    const { rerender } = render(<CurrentView {...props} />);
    const gallery = await screen.findByRole("list", { name: "Albums" });
    expect(within(gallery).getByRole("link", { name: /Supercell/ })).toBeVisible();

    rerender(
      <CurrentView {...props} route={{ view: "search", query: "kind:albums album:空想" }} />,
    );
    await within(gallery).findByRole("link", { name: /空想/ });

    expect(within(gallery).queryByRole("link", { name: /Supercell/ })).not.toBeInTheDocument();
    rerender(<CurrentView {...props} route={{ view: "search", query: "kind:albums" }} />);
    await waitFor(() => {
      expect(within(gallery).getAllByRole("link")).toHaveLength(2);
    });
  });

  it("translates the mounted album list without changing its titles or links", async () => {
    const props = viewPropsOf({ route: { view: "albums" }, tracks: LIBRARY });
    render(<CurrentView {...props} />);
    render(<LanguageSelect />);
    const language = screen.getByRole("combobox", { name: "Language" });
    const href = screen.getByRole("link", { name: /Supercell/ }).getAttribute("href");

    try {
      await userEvent.selectOptions(language, "zh-Hans");

      const gallery = screen.getByRole("list", { name: "专辑" });
      const album = within(gallery).getByRole("link", { name: /Supercell.*2 首歌曲/u });
      expect(album).toHaveAttribute("href", href);
      expect(within(album).getByRole("img", { name: "专辑" })).toBeVisible();
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });
});

describe("artist contents stay current", () => {
  it("keeps the artist editor open when a name-only page reloads after a rename", async () => {
    const artistId = artistIdOf("Starlight Ensembles");
    const credits = `/api/artists/${encodeURIComponent(artistId)}/credits`;
    function ArtistPage({ written }: { readonly written: string }) {
      const route = useRoute();
      const tracks = [trackOf(1, "Intro", { artist: written, artist_ids: [artistId] })];
      const names = {
        names: [{ ...artistNameOf(written), artist_ids: [artistId] }],
        artists: [],
        profiles: {},
        recommending: false,
      };
      return (
        <CurrentView
          {...viewPropsOf({ route, tracks, links: linksOf(names, tracks) })}
          artistNames={{ names, reload: vi.fn() }}
        />
      );
    }
    history.replaceState(null, "", "/#/artist?name=Starlight+Ensembles");
    serve({
      [`GET ${credits}`]: { body: ["Starlight Ensembles"] },
      [`POST ${credits}/preview`]: {
        body: { songs: 1, as_artist: 1, as_album_artist: 0, revision: "a".repeat(64) },
      },
      [`POST ${credits}/rename`]: { status: 204 },
    });
    const { rerender } = render(<ArtistPage written="Starlight Ensembles" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit details" }));
    await user.type(screen.getByRole("textbox", { name: "About" }), "Keep this draft.");
    await user.click(screen.getByRole("button", { name: "Rename credits…" }));
    const rename = within(screen.getByRole("dialog", { name: "Rename artist credits" }));
    await user.type(
      await rename.findByRole("textbox", { name: "New spelling" }),
      "Starlight Ensemble",
    );
    await user.click(rename.getByRole("button", { name: "Review changes" }));
    await user.click(await rename.findByRole("button", { name: "Rename credits" }));

    rerender(<ArtistPage written="Starlight Ensemble" />);

    expect(screen.getByRole("heading", { name: "Starlight Ensemble" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "About" })).toHaveValue("Keep this draft.");
  });

  it.each(["artists", "search"] as const)(
    "updates names, counts and durations in the mounted %s list",
    async (view) => {
      const props = viewPropsOf({
        route: view === "artists" ? { view } : { view, query: "kind:artists" },
        tracks: [
          trackOf(1, "First", { artist: "Ryo", duration_ms: 60_000 }),
          trackOf(2, "Second", { artist: "Ryo", duration_ms: 120_000 }),
          trackOf(3, "Other", { artist: "Sia", duration_ms: 180_000 }),
        ],
      });
      const { rerender } = render(<CurrentView {...props} />);
      const gallery = await screen.findByRole("list", { name: "Artists" });
      const original = within(gallery).getByRole("link", { name: /Ryo/u });
      expect(within(original).getByText("2 songs, 3 min")).toBeVisible();
      const updated = [
        trackOf(1, "First", { artist: "New name", duration_ms: 240_000 }),
        trackOf(3, "Other", { artist: "Sia", duration_ms: 180_000 }),
      ];

      rerender(<CurrentView {...props} tracks={updated} />);

      const renamed = await within(gallery).findByRole("link", { name: /New name/u });
      expect(within(renamed).getByText("1 song, 4 min")).toBeVisible();
      expect(renamed).toHaveAttribute(
        "href",
        hrefOf({ view: "artist", name: "New name", id: artistIdOf("New name") }),
      );
      expect(within(gallery).queryByRole("link", { name: /Ryo/u })).not.toBeInTheDocument();
      expect(within(gallery).getAllByRole("link")).toHaveLength(2);
    },
  );

  it("updates favorite marks while artist data stays unchanged", () => {
    const props = viewPropsOf({ route: { view: "artists" }, tracks: LIBRARY });
    const { rerender } = render(<CurrentView {...props} />);
    const artist = screen.getByRole("link", { name: /ryo/u });
    expect(artist.closest("li")).not.toHaveClass("favorite");

    rerender(
      <CurrentView {...props} favorites={{ ...props.favorites, artists: new Set(["ryo"]) }} />,
    );

    expect(artist.closest("li")).toHaveClass("favorite");
    expect(within(artist).getByTitle("Favorite")).toBeVisible();
    rerender(<CurrentView {...props} />);
    expect(artist.closest("li")).not.toHaveClass("favorite");
    expect(within(artist).queryByTitle("Favorite")).not.toBeInTheDocument();
  });

  it("updates chosen names and replaces or clears photos without changing the catalog", () => {
    const names = [artistNameOf("ryo", "known-ryo")];
    const known = knownArtistOf("known-ryo", "ryo", {
      shown_as: "Ryo the composer",
      photo: "first-photo",
    });
    const props = viewPropsOf({
      route: { view: "artists" },
      tracks: LIBRARY,
      links: linksOf({ names, artists: [known] }, LIBRARY),
    });
    const { rerender } = render(<CurrentView {...props} />);
    const original = screen.getByRole("link", { name: /Ryo the composer/u });
    const href = original.getAttribute("href");
    expect(original.querySelector(".avatar img")).toHaveAttribute(
      "src",
      "/api/covers/first-photo?size=medium&recipe=2",
    );
    const updated = { ...known, shown_as: "Ryo the musician", photo: "second-photo" };

    rerender(<CurrentView {...props} links={linksOf({ names, artists: [updated] }, LIBRARY)} />);

    const artist = screen.getByRole("link", { name: /Ryo the musician/u });
    expect(artist).toHaveAttribute("href", href);
    expect(artist.querySelector(".avatar img")).toHaveAttribute(
      "src",
      "/api/covers/second-photo?size=medium&recipe=2",
    );
    rerender(
      <CurrentView
        {...props}
        links={linksOf({ names, artists: [{ ...updated, photo: null }] }, LIBRARY)}
      />,
    );
    expect(artist.querySelector(".avatar img")).not.toBeInTheDocument();
    expect(artist.querySelector(".avatar")).toHaveTextContent("R");
  });

  it("translates a mounted list with unchanged props without translating names or links", async () => {
    const props = viewPropsOf({ route: { view: "artists" }, tracks: LIBRARY });
    render(<CurrentView {...props} />);
    render(<LanguageSelect />);
    const language = screen.getByRole("combobox", { name: "Language" });
    const href = screen.getByRole("link", { name: /ryo/u }).getAttribute("href");

    try {
      await userEvent.selectOptions(language, "zh-Hans");

      const gallery = screen.getByRole("list", { name: "艺人" });
      expect(within(gallery).getByRole("link", { name: /ryo.*2 首歌曲/u })).toHaveAttribute(
        "href",
        href,
      );
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });
});

describe("repeated gallery lengths", () => {
  it.each([
    ["albums", false],
    ["albums", true],
    ["artists", false],
    ["artists", true],
  ] as const)(
    "keeps %s labels current through duration and language changes (search: %s)",
    async (view, search) => {
      const tracks = [
        trackOf(1, "Dawn", { artist: "Ryo", album: "First", duration_ms: 181_000 }),
        trackOf(2, "Dusk", { artist: "Sia", album: "Second", duration_ms: 184_000 }),
      ];
      const props = viewPropsOf({
        route: search ? { view: "search", query: `kind:${view}` } : { view },
        tracks,
      });
      const { rerender } = render(<CurrentView {...props} />);
      render(<LanguageSelect />);
      const language = screen.getByRole("combobox", { name: "Language" });
      const gallery = await screen.findByRole("list", {
        name: view === "albums" ? "Albums" : "Artists",
      });
      const cards = within(gallery).getAllByRole("link");
      const destinations = cards.map((card) => card.getAttribute("href"));
      expect(cards).toHaveLength(2);
      for (const card of cards) expect(card).toHaveTextContent("1 song, 3 min");

      try {
        await userEvent.selectOptions(language, "zh-Hans");

        for (const card of cards) expect(card).toHaveTextContent("1 首歌曲，3 分钟");
        rerender(
          <CurrentView
            {...props}
            tracks={tracks.map((track) =>
              track.id === 2 ? { ...track, duration_ms: 210_000 } : track,
            )}
          />,
        );
        expect(cards[0]).toHaveTextContent("1 首歌曲，3 分钟");
        expect(cards[1]).toHaveTextContent("1 首歌曲，4 分钟");

        await userEvent.selectOptions(language, "en");

        expect(cards[0]).toHaveTextContent("1 song, 3 min");
        expect(cards[1]).toHaveTextContent("1 song, 4 min");
        expect(
          within(gallery)
            .getAllByRole("link")
            .map((card) => card.getAttribute("href")),
        ).toEqual(destinations);
      } finally {
        await userEvent.selectOptions(language, "auto");
      }
    },
  );
});

describe("the views", () => {
  it("explains an empty library and keeps the API link when the language changes", async () => {
    open("#/library", signedIn([]));
    render(<LanguageSelect />);
    const user = userEvent.setup();
    expect(await screen.findByRole("link", { name: "the API" })).toHaveAttribute("href", "/docs");

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");

      const link = screen.getByRole("link", { name: "API" });
      expect(link).toHaveAttribute("href", "/docs");
      expect(link.closest("p")).toHaveTextContent("添加本地音乐文件夹");
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("explains that an artist filter matched no albums without asking for more music", async () => {
    open("#/albums?artist=Unlisted");

    expect(await screen.findByText("No albums match this artist filter.")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Remove the filter Artist: Unlisted" }),
    ).toHaveAttribute("href", "#/albums");
    expect(screen.queryByText(/No music yet/u)).not.toBeInTheDocument();
  });

  it("uses every album member for its lyrics badge even when search shows only a matching song", async () => {
    const first = trackOf(1, "First light", { has_lyrics: true });
    const last = trackOf(2, "Last train");
    open("#/search?q=First", signedIn([first, last]));

    expect(await screen.findByRole("button", { name: "First light" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Last train" })).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Lyrics available/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("link", { name: "Albums" }));
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Albums" })).toBeInTheDocument();
    });

    expect(screen.queryByRole("img", { name: /All songs have lyrics/ })).not.toBeInTheDocument();
  });

  it("marks complete album lyrics on its tile and heading without decorating its artist", async () => {
    const tracks = LIBRARY.map((track) => ({ ...track, has_lyrics: track.album === "Supercell" }));
    open("#/albums", signedIn(tracks));
    const album = await screen.findByRole("link", { name: /Supercell/ });

    expect(
      within(album).getByRole("img", { name: "Album, All songs have lyrics" }),
    ).toBeInTheDocument();
    expect(album.querySelector(".group-name .kind-mark .lyrics-badge")).not.toBeNull();
    expect(album.querySelector(".cover .lyrics-badge")).toBeNull();
    await userEvent.click(album);

    expect(await screen.findByRole("heading", { name: "Supercell" })).toBeInTheDocument();
    expect(document.querySelector(".album-heading .kind-mark .lyrics-badge")).not.toBeNull();
    expect(document.querySelector(".album-heading .cover .lyrics-badge")).toBeNull();

    await userEvent.click(screen.getByRole("link", { name: "Artists" }));

    expect(await screen.findByRole("heading", { name: "Artists" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /lyrics/ })).not.toBeInTheDocument();
  });

  it("opens a split file's editor from its Cleanup suggestion without saving", async () => {
    open("#/clean-up", {
      ...signedIn([
        trackOf(7, "Live at Home", { kind: "album", split: true }),
        trackOf(8, "Opening", { album: "Live at Home", segment_of: 7 }),
      ]),
      "GET /api/missing-details?after=0": {
        body: {
          tracks: [
            {
              track_id: 7,
              title: "Live at Home",
              artist: "",
              album: "",
              kind: "album",
              key: "reviewed-album",
              fields: [
                { field: "album", candidates: [{ value: "Live at Home", origin: "library" }] },
              ],
              ai: "off",
            },
          ],
          next_after: null,
        },
      },
      "POST /api/missing-details/7/decision": {
        status: 409,
        body: {
          detail: "Use Edit details.",
          code: "missing_detail_review_required",
          impact: {
            details: [{ field: "year", before: 1974, after: "" }],
            split_songs: 1,
            affected_songs: 1,
            song_fields: ["year"],
          },
        },
      },
      "GET /api/tracks/7/details": {
        body: {
          ...detailsOf(7, {}, { video: { title: "Live at Home", year: 1974 } }),
          kind: { value: "album", reason: "split" },
        },
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Use Live at Home for Album" }),
    );

    const dialog = within(await screen.findByRole("dialog", { name: "Edit details" }));
    expect(await dialog.findByRole("textbox", { name: "Album" })).toHaveValue("Live at Home");
    expect(dialog.getByRole("region", { name: "Review before saving" })).toHaveTextContent(
      "1 split song would also change: Year.",
    );
  });

  it("opens on the Library, marked in the navigation", async () => {
    open("");

    expect(await screen.findByRole("button", { name: "Melt" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
  });

  it("lists the artists, and opens one's songs, with a way back", async () => {
    open("#/artists");

    await userEvent.click(await screen.findByRole("link", { name: /ryo/ }));

    expect(await screen.findByRole("heading", { name: "ryo" })).toBeInTheDocument();
    expect(songs()).toEqual(["Melt", "Shiver"]);
    const nav = screen.getByRole("navigation", { name: "Views" });
    expect(within(nav).getByRole("link", { name: "Artists" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.click(within(screen.getByRole("main")).getByRole("link", { name: "Artists" }));
    expect(await screen.findByRole("heading", { name: "Artists" })).toBeInTheDocument();
  });

  it("lists each album under its album artist", async () => {
    open("#/albums");

    expect(
      await screen.findByRole("link", { name: /Supercell.*ryo, 2 songs/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /空想.*Various, 1 song/ })).toBeInTheDocument();
  });

  it("opens the row's album from the keyboard without playing the song", async () => {
    open(
      "#/library",
      signedIn([
        trackOf(1, "First Light", {
          artist: "Guest",
          album: "Goodbye & Hello",
          album_artist: "North/South",
        }),
        trackOf(2, "Last Light", { artist: "West", album: "Goodbye & Hello" }),
        trackOf(3, "Demo", { album: "" }),
        trackOf(4, "Split recording", { album: "Old title", kind: "album", split: true }),
        trackOf(5, "Part One", { album: "New title", segment_of: 4 }),
      ]),
    );
    const user = userEvent.setup();
    const first = await screen.findByRole("row", { name: /First Light/u });
    const album = within(first).getByRole("link", {
      name: "Goodbye & Hello",
    });
    const other = within(screen.getByRole("row", { name: /Last Light/u })).getByRole("link", {
      name: "Goodbye & Hello",
    });
    expect(other).toHaveAttribute("href", "#/album?artist=West&name=Goodbye+%26+Hello");
    expect(screen.getByRole("row", { name: /Demo/u }).querySelector("td.album a")).toBeNull();
    expect(
      within(screen.getByRole("cell", { name: "Old title" })).queryByRole("link"),
    ).not.toBeInTheDocument();

    album.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { name: "Goodbye & Hello" })).toBeVisible();
    expect(location.hash).toBe("#/album?artist=North%2FSouth&name=Goodbye+%26+Hello");
    expect(songs()).toEqual(["First Light"]);
    expect(screen.getByText("Nothing playing")).toBeVisible();
  });

  it("links stored performers separately without waiting for artist metadata or splitting a name", async () => {
    let finishMetadata!: () => void;
    const metadata = new Promise<void>((resolve) => {
      finishMetadata = resolve;
    });
    open("#/library", {
      ...signedIn([
        trackOf(1, "Duet", { artist: "AC/DC & Sia", artists: ["AC/DC", "Sia"] }),
        trackOf(2, "Compilation", { artist: "群星" }),
      ]),
      "GET /api/artist-names": { after: metadata, body: { names: [], artists: [] } },
    });

    try {
      const duet = within(await screen.findByRole("row", { name: /Duet/u }));
      const artist = duet.getByRole("cell", { name: "AC/DC, Sia" });
      const links = within(artist).getAllByRole("link");
      expect(links.map((link) => link.textContent)).toEqual(["AC/DC", "Sia"]);
      expect(links[0]).toHaveAttribute(
        "href",
        hrefOf({ view: "artist", name: "AC/DC", id: artistIdOf("AC/DC") }),
      );
      const compilation = within(screen.getByRole("row", { name: /Compilation/u }));
      expect(
        within(compilation.getByRole("cell", { name: "群星" })).queryByRole("link"),
      ).toBeNull();

      await userEvent.click(within(artist).getByRole("link", { name: "Sia" }));

      expect(await screen.findByRole("heading", { name: "Sia" })).toBeVisible();
      expect(songs()).toEqual(["Duet"]);
      expect(screen.getByText("Nothing playing")).toBeVisible();
    } finally {
      cleanup();
      await act(async () => {
        finishMetadata();
        await metadata;
      });
    }
  });

  it("links an album credit to songs elsewhere in the Library but not to a search-only alias", async () => {
    const artistId = "artist-known";
    open("#/album?artist=The+Performer&name=Recording", {
      ...signedIn([
        trackOf(1, "Guest song", {
          artist: "Guest",
          album: "Recording",
          album_artist: "The Performer",
        }),
        trackOf(2, "Another song", { artist: "The Performer", album: "Other recording" }),
        trackOf(3, "Alias song", {
          artist: "Guest",
          album: "Second recording",
          album_artist: "Search Alias",
        }),
      ]),
      "GET /api/artist-names": {
        body: {
          names: [artistNameOf("The Performer", artistId)],
          artists: [
            knownArtistOf(artistId, "The Performer", {
              aliases: [{ name: "Search Alias", locale: null, primary: false }],
            }),
          ],
        },
      },
    });

    await userEvent.click(await screen.findByRole("link", { name: "The Performer" }));

    expect(await screen.findByRole("heading", { name: "The Performer" })).toBeVisible();
    expect(songs()).toEqual(["Another song"]);
    act(() => {
      location.hash = "#/album?artist=Search+Alias&name=Second+recording";
    });
    expect(await screen.findByRole("heading", { name: "Second recording" })).toBeVisible();
    expect(screen.getByText("Search Alias", { exact: true })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Search Alias" })).toBeNull();
  });

  it("only links Album artist cells whose credits have a local profile", async () => {
    open(
      "#/library",
      signedIn([
        trackOf(1, "Compilation song", { artist: "Guest", album_artist: "Various Artists" }),
        trackOf(2, "Tribute song", { artist: "Guest", album_artist: "Performer" }),
        trackOf(3, "Solo song", { artist: "Performer" }),
      ]),
    );
    const user = userEvent.setup();
    await user.click(await screen.findByText("Columns", { exact: true }));
    const column = screen.getByRole("checkbox", { name: "Album artist" });
    await user.click(column);
    try {
      const tribute = within(screen.getByRole("row", { name: /Tribute song/u }));
      const albumArtist = within(tribute.getByRole("cell", { name: "Performer" }));
      expect(albumArtist.getByRole("link", { name: "Performer" })).toHaveAttribute(
        "href",
        "#/artist?name=Performer",
      );
      const compilation = within(screen.getByRole("row", { name: /Compilation song/u }));
      expect(
        within(compilation.getByRole("cell", { name: "Various Artists" })).queryByRole("link"),
      ).toBeNull();
    } finally {
      await user.click(column);
    }
  });

  it("shows a song's cover in its row as a small thumbnail", async () => {
    open("", signedIn(withCovers(), [favoritesPlaylistOf([1])]));

    const melt = (await screen.findByRole("button", { name: "Melt" })).closest("tr");

    expect(melt?.querySelector(".cover img")).toHaveAttribute(
      "src",
      "/api/covers/supercell?size=small&recipe=2",
    );
  });

  it("shows an album's cover on its tile as a medium thumbnail", async () => {
    open("#/albums", signedIn(withCovers(), [favoritesPlaylistOf([1])]));

    const supercell = await screen.findByRole("link", { name: /Supercell.*ryo, 2 songs/ });

    expect(supercell.querySelector(".cover img")).toHaveAttribute(
      "src",
      "/api/covers/supercell?size=medium&recipe=2",
    );
  });

  it("plays every album whole, one after another, from Albums", async () => {
    open("#/albums");

    await userEvent.click(await screen.findByRole("button", { name: "Play every album" }));

    const queue = screen.getByRole("region", { name: "Up next" });
    expect(
      within(queue)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".entry-title")?.textContent),
    ).toEqual(["Shiver", "クジラ"]);
  });

  it("opens each view with no filters on, whatever the last view had", async () => {
    open("");
    await userEvent.click(await screen.findByText("Filter"));
    const filters = screen.getByRole("group", { name: "Filters" });
    await userEvent.selectOptions(within(filters).getByLabelText("Artist"), "ルワン");
    expect(songs()).toEqual(["クジラ"]);

    await userEvent.click(screen.getByRole("link", { name: "Downloads" }));
    await userEvent.click(await screen.findByRole("tab", { name: "Downloaded" }));

    expect(await screen.findByRole("heading", { name: "Downloads" })).toBeInTheDocument();
    expect(songs()).toEqual(["Shiver"]);
    expect(screen.queryByRole("button", { name: "Clear filters" })).not.toBeInTheDocument();
  });

  it("marks a view headed by its rail name, which a minimized rail's menu says instead", async () => {
    open("");

    const library = await screen.findByRole("heading", { name: "Library" });
    expect(library).toHaveAttribute("data-rail-named");

    open(`#/artist?name=${encodeURIComponent("ルワン")}`);

    const artist = await screen.findByRole("heading", { name: "ルワン" });
    expect(artist).not.toHaveAttribute("data-rail-named");
  });

  it("opens the Radio tab, with the Account's own station", async () => {
    open("");

    await userEvent.click(await screen.findByRole("link", { name: "Radio" }));

    expect(await screen.findByRole("heading", { name: "Radio" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play my station" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Radio" })).toHaveAttribute("aria-current", "page");
  });

  it("lists only the songs downloaded", async () => {
    open("#/downloaded");

    expect(await screen.findByRole("button", { name: "Shiver" })).toBeInTheDocument();
    expect(songs()).toEqual(["Shiver"]);
  });
});

describe("Settings search", () => {
  afterEach(() => {
    localStorage.removeItem("medleyplay.settings.folded.v1");
  });

  it("waits for Enter before opening Your ratings, and opens it again by click", async () => {
    const { calls } = open("#/library");
    const box = await screen.findByRole("combobox", { name: "Search" });
    await userEvent.click(box);
    vi.useFakeTimers();
    fireEvent.change(box, { target: { value: "settings" } });
    fireEvent.change(box, { target: { value: "settings: rating" } });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    vi.useRealTimers();

    expect(location.hash).toBe("#/library");
    expect(screen.getByRole("option", { name: "Your ratings" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    const toggle = await screen.findByRole("button", { name: "Your ratings" });
    expect(location.hash).toBe("#/settings?section=ratings");
    // Settings focuses the section once it has drawn it, so focus may arrive a moment later.
    await waitFor(() => {
      expect(toggle).toHaveFocus();
    });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    const section = screen.getByRole("region", { name: "Your ratings" });
    const scroll = vi.spyOn(section, "scrollIntoView");
    await userEvent.click(box);
    await userEvent.paste("SETTINGS: RATING");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("option", { name: "Your ratings" }));
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveFocus();
    expect(scroll).toHaveBeenCalled();
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
  });

  it("matches a translated title on Settings and keeps the section ID in the URL", async () => {
    await SettingsPart.preload();
    open("#/settings");
    const language = await screen.findByLabelText("Language");
    await userEvent.selectOptions(language, "zh-Hans");
    try {
      await userEvent.click(screen.getByRole("combobox", { name: "搜索" }));
      await userEvent.paste("settings: 输入");
      expect(screen.getByRole("option", { name: "输入与语言" })).toBeVisible();
      await userEvent.selectOptions(language, "en");
      await userEvent.click(screen.getByRole("combobox", { name: "Search" }));
      await userEvent.click(screen.getByRole("option", { name: "Input and language" }));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Input and language" })).toHaveFocus();
      });
      expect(location.hash).toBe("#/settings?section=input-and-language");
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });

  it.each(["member", "admin"])("offers only sections visible to the %s role", async (role) => {
    open("#/albums", { ...signedIn(LIBRARY), "GET /api/me": { body: { ...ALICE, role } } });
    const box = await screen.findByRole("combobox", { name: "Search" });
    await userEvent.click(box);
    await userEvent.paste("settings:");
    expect(screen.getByRole("option", { name: "Appearance" })).toBeVisible();
    expect(Boolean(screen.queryByRole("option", { name: "Other devices" }))).toBe(role === "admin");
    await userEvent.keyboard("{ArrowDown}{ArrowUp}");
    expect(screen.getByRole("option", { selected: true })).toHaveAccessibleName("Appearance");
    await userEvent.keyboard("{Escape}{Enter}");
    expect(screen.queryByRole("listbox")).toBeNull();
    await userEvent.paste(" nowhere");
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText("No matching settings.")).toBeVisible();
    expect(screen.queryByRole("option")).toBeNull();
    expect(location.hash).toBe("#/albums");
  });
});

describe("search suggestions", () => {
  it("offers the artists a search names, each to show, its songs, and its albums", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "ルワ");

    const offered = within(screen.getByRole("listbox", { name: "Suggestions" }));
    const options = offered.getAllByRole("option");
    expect(options).toHaveLength(4);
    expect(options[0]).toHaveAccessibleName("ルワン 1 song");
    expect(options[1]).toHaveAccessibleName("Songs");
    expect(options[2]).toHaveAccessibleName("Albums");
    expect(options[3]).toHaveAccessibleName("Group the Library by artist");
    expect(offered.getByRole("group", { name: "ルワン" })).toContainElement(options[2] ?? null);
  });

  it("goes to the artist chosen with the arrow keys and Enter", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "ルワ{ArrowDown}");
    const offered = within(screen.getByRole("listbox", { name: "Suggestions" }));
    expect(box).toHaveAttribute(
      "aria-activedescendant",
      offered.getByRole("option", { name: "ルワン 1 song" }).id,
    );
    await userEvent.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { level: 2, name: "ルワン" })).toBeVisible();
    expect(box).toHaveValue("");
    expect(screen.queryByRole("listbox", { name: "Suggestions" })).toBeNull();
  });

  it("shows only the artist's songs in the Library, as a filter there", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "ルワ");
    await userEvent.click(screen.getByRole("option", { name: "Songs" }));

    expect(await screen.findByRole("heading", { name: "Library" })).toBeVisible();
    expect(songs()).toEqual(["クジラ"]);
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeInTheDocument();
    await waitFor(() => {
      expect(location.hash).toBe("#/library");
    });
  });

  it("keeps the artist's songs by every name they are written by, as its page does", async () => {
    open(
      hrefOf({ view: "library", artist: "ryo" }),
      signedIn([
        trackOf(1, "Melt", { artist: "ryo" }),
        trackOf(2, "Shiver", { artist: "Ryo" }),
        trackOf(3, "クジラ", { artist: "ルワン" }),
      ]),
    );

    await screen.findByRole("button", { name: "Melt" });

    expect(songs()).toEqual(["Melt", "Shiver"]);
    expect(
      screen.getByRole("button", { name: "Remove the filter Artist: ryo / Ryo" }),
    ).toBeVisible();
  });

  it("shows only the albums the artist sings on, until the filter is removed", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "ルワ");
    await userEvent.click(screen.getByRole("option", { name: "Albums" }));

    const albums = await screen.findByRole("list", { name: "Albums" });
    expect(within(albums).getAllByRole("link")).toHaveLength(1);
    expect(within(albums).getByRole("link", { name: /空想/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Remove the filter Artist: ルワン" }));
    expect(
      within(await screen.findByRole("list", { name: "Albums" })).getAllByRole("link"),
    ).toHaveLength(2);
  });

  it("groups the Library by artist", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "ryo");
    await userEvent.click(screen.getByRole("option", { name: "Group the Library by artist" }));

    expect(await screen.findByLabelText("Group by")).toHaveValue("artist");
  });

  it("stays open when pressed between its choices", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "ルワ");
    await userEvent.click(screen.getByRole("listbox", { name: "Suggestions" }));

    expect(box).toHaveFocus();
    expect(screen.getByRole("listbox", { name: "Suggestions" })).toBeVisible();
  });

  it("closes on Escape, keeping what was typed", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "ryo{Escape}");

    expect(screen.queryByRole("listbox", { name: "Suggestions" })).toBeNull();
    expect(box).toHaveValue("ryo");
    expect(box).toHaveAttribute("aria-expanded", "false");
  });

  it("lists the tags on ArrowDown in an empty box, and starts the one chosen", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.click(box);
    await userEvent.keyboard("{ArrowDown}");
    const tags = screen.getByRole("listbox", { name: "Search by" });
    await userEvent.click(within(tags).getByRole("option", { name: /^artist:/ }));

    expect(box).toHaveAccessibleDescription("Artist:");
    expect(box).toHaveFocus();
  });

  it("shows translated search help with values the parser accepts", async () => {
    open("");
    render(<LanguageSelect />);
    const user = userEvent.setup();
    await screen.findByRole("button", { name: "Melt" });

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");
      await user.click(screen.getByRole("combobox", { name: "搜索" }));
      await user.keyboard("{ArrowDown}");

      const tags = screen.getByRole("listbox", { name: "搜索标签" });
      expect(within(tags).getByRole("option", { name: /^favorite:/u })).toHaveTextContent(
        "填 yes（仅收藏）或 no（仅未收藏）",
      );
      expect(within(tags).getByRole("option", { name: /^kind:/u })).toHaveTextContent(
        "填 songs（歌曲）、albums（专辑）或 artists（艺人）",
      );
    } finally {
      await user.selectOptions(screen.getByRole("combobox", { name: "语言" }), "auto");
    }
  });

  it("completes a site's name being typed, and searches it when chosen", async () => {
    open("", withBilibili());
    const box = await screen.findByRole("combobox", { name: "Search" });

    await userEvent.type(box, "bi");
    await userEvent.click(screen.getByRole("option", { name: /^bilibili:/u }));

    expect(screen.getByRole("radio", { name: "Bilibili" })).toBeChecked();
    expect(box).toHaveValue("");
    expect(box).toHaveFocus();
  });

  it("completes a tag's name being typed, keeping the words before it", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "melt ar");
    await userEvent.click(screen.getByRole("option", { name: /^artist:/u }));

    expect(box).toHaveAccessibleDescription("melt Artist:");
    expect(box).toHaveValue("");
  });

  it("takes the first completion on Tab", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "ar{Tab}");

    expect(box).toHaveAccessibleDescription("Artist:");
    expect(box).toHaveFocus();
  });

  it("offers no completion for a single letter", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "a");

    expect(screen.queryByRole("option", { name: /^artist:/u })).toBeNull();
  });

  it("offers no site to complete where only the Library can be searched", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "bi");

    expect(screen.queryByRole("option", { name: /^bilibili:/u })).toBeNull();
  });

  it("lists the tags when the pointer rests on an empty box", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    await userEvent.hover(screen.getByRole("combobox", { name: "Search" }));
    act(() => {
      vi.advanceTimersByTime(800);
    });

    expect(screen.getByRole("listbox", { name: "Search by" })).toBeVisible();
  });
});

describe("playlists", () => {
  it("confirms the saved playlist names in the selected language", async () => {
    const car = playlistOf("p1", "Car", []);
    const gym = playlistOf("p2", "Search", []);
    open("#/library", {
      ...signedIn(LIBRARY, [car, gym]),
      "PUT /api/playlists/p1": { body: { ...car, track_ids: [1] } },
      "PUT /api/playlists/p2": { body: { ...gym, track_ids: [1] } },
    });
    render(<LanguageSelect />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for Melt" }));
    await user.click(screen.getByRole("menuitem", { name: "Add to playlist…" }));
    const dialog = within(await screen.findByRole("dialog"));
    await user.click(await dialog.findByRole("checkbox", { name: /^Car/u }));
    await user.click(dialog.getByRole("checkbox", { name: /^Search/u }));
    await user.click(dialog.getByRole("button", { name: "Add to 2 playlists" }));
    expect(await screen.findByText("Added “Melt” to Car and Search.")).toBeVisible();

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");

      expect(screen.getByText("已将「Melt」添加到 Car和Search。")).toBeVisible();
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("explains a newer smart-playlist rule version instead of saying the playlist is empty", async () => {
    const playlist = {
      ...playlistOf("p1", "Search", []),
      unreadable: "The rules are version 2, newer than this server reads.",
    };
    open("#/playlists", signedIn(LIBRARY, [playlist]));
    render(<LanguageSelect />);
    const user = userEvent.setup();
    await screen.findByRole("link", { name: /Search.*Smart playlist rules unavailable/u });

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");
      await user.click(screen.getByRole("link", { name: /Search.*智能播放列表规则无法读取/u }));

      expect(await screen.findByRole("heading", { name: "Search" })).toBeVisible();
      expect(screen.getByText("规则版本为 2，当前服务器不支持此版本。")).toBeVisible();
      expect(screen.queryByText("此播放列表中还没有歌曲。")).not.toBeInTheDocument();
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("translates the built-in Favorites but preserves a household playlist with that name", async () => {
    open(
      "#/playlists",
      signedIn(LIBRARY, [favoritesPlaylistOf([1]), playlistOf("p1", "Favorites", [2, 3])]),
    );
    render(<LanguageSelect />);
    const user = userEvent.setup();
    await screen.findByRole("heading", { name: "Playlists" });

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");

      expect(screen.getByRole("heading", { name: "播放列表" })).toHaveAttribute("data-rail-named");
      expect(await screen.findByRole("link", { name: /^收藏\s*1 首歌曲/u })).toBeVisible();
      expect(screen.getByRole("link", { name: /^Favorites\s*2 首歌曲/u })).toBeVisible();
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("lists the server's Favorites once, first, then the Account's Playlists", async () => {
    open("#/playlists");
    await screen.findByRole("link", { name: /^Mornings/u });

    const links = within(await screen.findByRole("list", { name: "Playlists" })).getAllByRole(
      "link",
    );

    expect(links.map((link) => link.textContent)).toEqual([
      "Favorites1 song, 3 min",
      "Mornings3 songs, 9 min",
    ]);
  });

  it("makes Favorites from the hearts, and follows a heart taken away", async () => {
    open("#/playlist?id=favorites", {
      ...signedIn(LIBRARY),
      "PUT /api/tracks/1/favorite": { body: trackOf(1, "Melt", { favorite: false }) },
    });
    expect(await screen.findByRole("button", { name: "Melt" })).toBeInTheDocument();

    await userEvent.click(
      within(screen.getByRole("main")).getByRole("button", { name: "Favorite Melt" }),
    );

    expect(await screen.findByText(/No favorites yet/)).toBeInTheDocument();
  });

  it("reads nothing beside the songs again for a heart given", async () => {
    const { calls } = open("#/library", {
      ...signedIn(LIBRARY),
      "PUT /api/tracks/2/favorite": { body: trackOf(2, "Shiver", { favorite: true }) },
    });
    const sideReads = () => calls.filter((call) => SIDE_READS.has(call)).length;
    await waitFor(() => {
      expect(sideReads()).toBe(SIDE_READS.size);
    });

    await userEvent.click(
      within(screen.getByRole("main")).getByRole("button", { name: "Favorite Shiver" }),
    );
    await waitFor(() => {
      expect(calls).toContain("PUT /api/tracks/2/favorite");
    });
    await act(() => new Promise((settled) => setTimeout(settled, 500)));

    expect(sideReads()).toBe(SIDE_READS.size);
  });

  it("plays a Playlist's songs in its order, a song as often as it holds it", async () => {
    open("#/playlist?id=p1");

    expect(await screen.findByRole("heading", { name: "Mornings" })).toBeInTheDocument();
    expect(songs()).toEqual(["Shiver", "Melt", "Shiver"]);
  });
});

describe("keeping a Playlist downloaded", () => {
  it("keeps a Playlist's songs downloaded once switched on, as the server saved it", async () => {
    const sent: unknown[] = [];
    open("#/playlist?id=p1", {
      ...signedIn(LIBRARY, [favoritesPlaylistOf([1]), playlistOf("p1", "Mornings", [2, 1, 2])]),
      "PUT /api/playlists/p1/keep_downloaded": (body) => {
        sent.push(body);
        return { body: { ...playlistOf("p1", "Mornings", [2, 1, 2]), keep_downloaded: true } };
      },
    });
    const keep = await screen.findByRole("switch", { name: "Keep downloaded" });
    expect(keep).not.toBeChecked();

    await userEvent.click(keep);

    expect(sent).toEqual([{ keep_downloaded: true }]);
    await waitFor(() => {
      expect(screen.getByRole("switch", { name: "Keep downloaded" })).toBeChecked();
    });
  });

  it("keeps Favorites downloaded too, through the Playlist the server keeps for them", async () => {
    const favorites = favoritesPlaylistOf([1]);
    const sent: string[] = [];
    open("#/playlist?id=favorites", {
      ...signedIn(LIBRARY, [favorites]),
      [`PUT /api/playlists/${favorites.id}/keep_downloaded`]: () => {
        sent.push(favorites.id);
        return { body: { ...favorites, keep_downloaded: true } };
      },
    });

    await userEvent.click(await screen.findByRole("switch", { name: "Keep downloaded" }));

    expect(sent).toEqual([favorites.id]);
  });

  it("says why when the server refuses, and leaves the switch as it was", async () => {
    open("#/playlist?id=p1", {
      ...signedIn(LIBRARY, [favoritesPlaylistOf([1]), playlistOf("p1", "Mornings", [2, 1, 2])]),
      "PUT /api/playlists/p1/keep_downloaded": {
        status: 404,
        body: { detail: "No Playlist p1." },
      },
    });

    await userEvent.click(await screen.findByRole("switch", { name: "Keep downloaded" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No Playlist p1.");
    expect(screen.getByRole("switch", { name: "Keep downloaded" })).not.toBeChecked();
  });
});

describe("search", () => {
  it("keeps a tagged search and its matches when the interface language changes", async () => {
    const route = hrefOf({ view: "search", query: "favorite:yes" });
    open(route, signedIn([trackOf(1, "Search", { favorite: true }), trackOf(2, "Another song")]));
    render(<LanguageSelect />);
    const user = userEvent.setup();
    expect(await screen.findByRole("button", { name: "Search" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Search" })).toHaveAccessibleDescription(
      "Favorite: yes",
    );

    try {
      const language = screen.getByRole("combobox", { name: "Language" });
      await user.selectOptions(language, "zh-Hans");

      expect(screen.getByRole("combobox", { name: "搜索" })).toHaveAccessibleDescription(
        "收藏：yes",
      );
      expect(screen.getByRole("heading", { name: "搜索结果：收藏：yes" })).toBeVisible();
      expect(screen.getByRole("region", { name: "找到的歌曲" })).toBeVisible();
      expect(location.hash).toBe(route);
      expect(songs()).toEqual(["Search"]);
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("finds songs, artists, and albums as you type, ignoring hiragana or katakana", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "くじら");

    const found = await screen.findByRole("region", { name: "Songs found" });
    expect(within(found).getByRole("button", { name: "クジラ" })).toBeInTheDocument();
    expect(location.hash).toBe(`#/search?q=${encodeURIComponent("くじら")}`);
  });

  it("turns a field typed into a tag, the words after it its value", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "artist:ryo");

    expect(box).toHaveAccessibleDescription("Artist:");
    expect(box).toHaveValue("ryo");
    await waitFor(() => {
      expect(location.hash).toBe(hrefOf({ view: "search", query: "artist:ryo" }));
    });
  });

  it("keeps a tag on Enter, leaving the box for plain words", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "artist:ryo{Enter}melt");

    expect(box).toHaveAccessibleDescription("Artist: ryo");
    expect(box).toHaveValue("melt");
    await waitFor(() => {
      expect(location.hash).toBe(hrefOf({ view: "search", query: "artist:ryo melt" }));
    });
  });

  it("chooses a tag with the first Backspace and removes it with the second", async () => {
    open(`#/search?q=${encodeURIComponent('artist:ryo album:"Super cell"')}`);
    const box = await screen.findByRole("combobox", { name: "Search" });
    expect(box).toHaveAccessibleDescription("Artist: ryo Album: Super cell");

    await userEvent.type(box, "{Backspace}");

    expect(screen.getByTitle("Press Backspace again to remove")).toHaveTextContent(
      "Album: Super cell",
    );

    await userEvent.type(box, "{Backspace}");

    expect(box).toHaveAccessibleDescription("Artist: ryo");
    await waitFor(() => {
      expect(location.hash).toBe(hrefOf({ view: "search", query: "artist:ryo" }));
    });
  });

  it("removes a tag by its own button, and clears tags and words together", async () => {
    open(`#/search?q=${encodeURIComponent("artist:ryo album:Supercell melt")}`);
    const box = await screen.findByRole("combobox", { name: "Search" });

    await userEvent.click(screen.getByRole("button", { name: "Remove Artist: ryo" }));

    expect(box).toHaveAccessibleDescription("Album: Supercell");
    expect(screen.getByText("Artist: ryo removed.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Clear search" }));

    expect(screen.queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("clears the search, tags and all, on Escape", async () => {
    open(`#/search?q=${encodeURIComponent("artist:ryo melt")}`);
    const box = await screen.findByRole("combobox", { name: "Search" });

    await userEvent.type(box, "{Escape}");

    expect(screen.queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(box).toHaveValue("");
  });

  it("turns tags pasted into the box into tags", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });
    const box = screen.getByRole("combobox", { name: "Search" });
    await userEvent.click(box);

    await userEvent.paste("artist:ryo melt");

    expect(box).toHaveAccessibleDescription("Artist: ryo");
    expect(box).toHaveValue("melt");
  });

  it("titles the results by the tags and words asked", async () => {
    open(`#/search?q=${encodeURIComponent('artist:"ryo" melt')}`);

    expect(
      await screen.findByRole("heading", { name: "Results for Artist: ryo, “melt”" }),
    ).toBeInTheDocument();
  });

  it("opens a search from its link, the box holding what was searched", async () => {
    open("#/search?q=supercell");

    const albums = await screen.findByRole("region", { name: "Albums found" });

    expect(within(albums).getByRole("link", { name: /Supercell/ })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Search" })).toHaveValue("supercell");
  });

  it("says when nothing matches", async () => {
    open("#/search?q=nowhere");

    expect(await screen.findByText(/Nothing in your Library matches/)).toBeInTheDocument();
  });

  it("offers a music site a plugin provides as a place to search, after the Library", async () => {
    open("", withBilibili());

    const scope = await screen.findByRole("radiogroup", { name: "Search in" });

    expect(within(scope).getByRole("radio", { name: "Library" })).toBeChecked();
    expect(within(scope).getByRole("radio", { name: "Bilibili" })).toBeEnabled();
  });

  it("marks each place to search by its icon, naming it on hover", async () => {
    open("", withBilibili());

    const scope = await screen.findByRole("radiogroup", { name: "Search in" });

    for (const name of ["Library", "Bilibili"]) {
      const place = within(scope).getByRole("radio", { name }).closest("label");
      expect(place).toHaveAttribute("title", name);
      expect(place?.querySelector("svg")).not.toBeNull();
    }
  });

  it.each(["Library", "Bilibili"])(
    "tabs from the selected %s scope to the search field without moving focus on selection",
    async (name) => {
      open("", withBilibili());
      const scope = await screen.findByRole("radio", { name });
      const box = screen.getByRole("combobox", { name: "Search" });

      await userEvent.click(scope);

      expect(scope).toBeChecked();
      expect(scope).toHaveFocus();

      await userEvent.tab();

      expect(box).toHaveFocus();

      await userEvent.tab({ shift: true });

      expect(scope).toHaveFocus();
    },
  );

  it("resumes a saved result from the old Find bookmark without asking the site or adding a song", async () => {
    const saved = { id: 8, state: "succeeded", label: "Night Drive", message: "", result: null };
    const { calls } = open("#/downloads?section=find", {
      ...signedIn([]),
      "GET /api/links/lookups": { body: [saved] },
      "GET /api/links/lookups/8": { body: { ...saved, result: lookupOf(1) } },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Review" }));

    await userEvent.click(await screen.findByRole("checkbox", { name: "Edit titles and artists" }));
    expect(await screen.findByRole("textbox", { name: "Title of part 1" })).toHaveValue(
      "Night Drive",
    );
    expect(calls).not.toContain("POST /api/links/lookups");
    expect(calls).not.toContain("POST /api/links/lookups/8");
  });

  it("shows pending and failed video lookups inline and dismisses only the selected one", async () => {
    const pending = { id: 7, state: "running", label: "Video A", message: "", result: null };
    const failed = {
      ...pending,
      id: 8,
      state: "failed",
      label: "Video B",
      message: "Not a video.",
    };
    let dismissed = false;
    const { calls } = open("#/downloads?section=find", {
      ...signedIn([]),
      "GET /api/links/lookups": () => ({ body: dismissed ? [pending] : [pending, failed] }),
      "DELETE /api/links/lookups/8": () => {
        dismissed = true;
        return { status: 204 };
      },
    });

    const row = (await screen.findByText("Video B")).closest("li");
    if (!row) throw new Error("Expected the failed lookup in a list item.");
    expect(within(row).getByText("Not a video.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Review" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel lookup" })).toBeVisible();
    await userEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => {
      expect(screen.queryByText("Video B")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Video A")).toBeVisible();
    expect(calls).toContain("DELETE /api/links/lookups/8");
  });

  it("takes a link or a code with Bilibili chosen, and opens the add dialog on Enter", async () => {
    const { calls } = open("", {
      ...withBilibili(),
      "POST /api/links/lookups": { body: { id: 8, state: "queued", result: null } },
      "GET /api/links/lookups": { body: [{ id: 8, state: "succeeded", result: null }] },
      "GET /api/links/lookups/8": { body: { id: 8, state: "succeeded", result: lookupOf(1) } },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "BV1Xx41117Tz{Enter}");

    expect(await screen.findByText("【MV】Night Drive")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Add from Bilibili" })).toContainElement(
      screen.getByText("【MV】Night Drive"),
    );
    expect(calls.filter((call) => call === "POST /api/links/lookups")).toHaveLength(1);
    expect(location.hash).toBe("");
    expect(screen.getByRole("combobox", { name: "Search" })).toHaveValue("");
  });

  it("shows the starting state immediately without offering an unconfirmed background lookup", async () => {
    // The site never answers, so all the dialog can show is that it asked.
    open("", {
      ...withBilibili(),
      "POST /api/links/lookups": { after: new Promise(() => undefined) },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "BV1Xx41117Tz{Enter}");

    const dialog = screen.getByRole("dialog", { name: "Add from Bilibili" });
    expect(within(dialog).getByText("Starting lookup…")).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "Continue in background" }),
    ).not.toBeInTheDocument();
  });

  it("counts a late acceptance once even if a lookup-list read is still pending", async () => {
    let accept: () => void = () => undefined;
    let reconcile: () => void = () => undefined;
    const acceptance = new Promise<void>((resolve) => {
      accept = resolve;
    });
    const listRead = new Promise<void>((resolve) => {
      reconcile = resolve;
    });
    const queued = { id: 8, state: "queued", label: "Night Drive", message: "", result: null };
    const { calls } = open("#/library", {
      ...withBilibili(),
      "POST /api/links/lookups": { body: queued, after: acceptance },
      "GET /api/links/lookups": { body: [queued], after: listRead },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "BV1Xx41117Tz{Enter}");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("link", { name: /open video lookup/u })).not.toBeInTheDocument();

    accept();

    expect(
      await screen.findByRole("link", { name: "Downloads, 1 open video lookup" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Add from Bilibili" })).not.toBeInTheDocument();
    await act(async () => {
      reconcile();
      await listRead;
    });
    expect(screen.getByRole("link", { name: "Downloads, 1 open video lookup" })).toHaveTextContent(
      "Downloads 1",
    );
    expect(calls.filter((call) => call.startsWith("POST /api/links"))).toEqual([
      "POST /api/links/lookups",
    ]);
  });

  it.each(["unchanged", "typed", "scope switched", "scope cleared"] as const)(
    "reports a late lookup refusal only if search is unchanged: %s",
    async (change) => {
      let refuse: () => void = () => undefined;
      const after = new Promise<void>((resolve) => {
        refuse = resolve;
      });
      open("#/library", {
        ...withBilibili(),
        "POST /api/links/lookups": {
          status: 422,
          body: { detail: "The link doesn't name a video." },
          after,
        },
      });
      await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
      const search = screen.getByRole("combobox", { name: "Search" });
      await userEvent.type(search, "BV1Xx41117Tz{Enter}");
      await userEvent.click(
        within(screen.getByRole("dialog", { name: "Add from Bilibili" })).getByRole("button", {
          name: "Close",
        }),
      );
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      });
      if (change === "typed") await userEvent.type(search, "another video");
      if (change === "scope switched")
        await userEvent.click(screen.getByRole("radio", { name: "Library" }));
      if (change === "scope cleared") {
        search.focus();
        await userEvent.keyboard("{Backspace}");
      }

      await act(async () => {
        refuse();
        await after;
      });

      const alert = screen.queryByText(
        "Could not open the video lookup: The link doesn't name a video.",
      );
      if (change !== "unchanged") expect(alert).not.toBeInTheDocument();
      else {
        expect(alert).toHaveAttribute("role", "alert");
        await userEvent.type(search, "another video");
        expect(alert).not.toBeInTheDocument();
      }
      expect(screen.getByRole("link", { name: "Downloads" })).toHaveTextContent("Downloads");
    },
  );

  it("adds what is chosen, says so, and asks for the Tracks again", async () => {
    const confirm = vi.fn(() => ({ body: [{ part: 1, track_id: 9, source_id: 90, job: null }] }));
    const { calls } = open("", {
      ...withBilibili(),
      "POST /api/links/lookups": { body: { id: 8, state: "succeeded", result: lookupOf(1) } },
      "POST /api/links/lookups/8": confirm,
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "BV1Xx41117Tz{Enter}");
    await screen.findByText("【MV】Night Drive");
    const dialog = screen.getByRole("dialog", { name: "Add from Bilibili" });

    await userEvent.click(within(dialog).getByRole("button", { name: "Download 1 file" }));

    expect(await screen.findByText("Added 1 song. They are downloading.")).toBeVisible();
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      mode: "download",
      parts: [1],
      quality: "best",
    });
    expect(calls.filter((call) => call === "GET /api/tracks")).toHaveLength(2);
    // The Downloads are read again, so the songs added show downloading at once.
    expect(calls.filter((call) => call === "GET /api/downloads")).toHaveLength(2);
  });

  it("opens the grouped download album before its songs finish loading", async () => {
    let finishRead: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const confirm = vi.fn(() => ({
      body: [
        { part: 1, track_id: 9, source_id: 90, job: null },
        { part: 2, track_id: 10, source_id: 91, job: null },
      ],
    }));
    open("", {
      ...withBilibili(),
      "GET /api/tracks": () => ({
        ...(confirm.mock.calls.length > 0 && { after }),
        body: confirm.mock.calls.length
          ? [
              ...LIBRARY,
              trackOf(9, "First part", { artist: "", album: "Mixtape", track_number: 1 }),
              trackOf(10, "Second part", { artist: "", album: "Mixtape", track_number: 2 }),
            ]
          : LIBRARY,
      }),
      "POST /api/links/lookups": { body: { id: 8, state: "succeeded", result: lookupOf(2) } },
      "POST /api/links/lookups/8": confirm,
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "BV1Xx41117Tz{Enter}");
    const form = within(screen.getByRole("dialog", { name: "Add from Bilibili" }));
    await userEvent.click(
      await form.findByRole("checkbox", { name: "Group these separate files in one album" }),
    );

    await userEvent.click(form.getByRole("button", { name: "Download 2 files" }));

    expect(await screen.findByRole("heading", { name: "Mixtape" })).toBeVisible();
    expect(location.hash).toBe(hrefOf({ view: "album", artist: "", name: "Mixtape" }));
    await act(async () => {
      finishRead();
      await after;
    });
    expect(await screen.findByRole("button", { name: "First part" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Second part" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Melt" })).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      mode: "album",
      parts: [1, 2],
      quality: "best",
      album: "Mixtape",
      artist: "",
    });
  });

  it("does not search the Library as you type with Bilibili chosen", async () => {
    open("", withBilibili());
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "melt");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(location.hash).not.toContain("search");
  });

  it("switches to Bilibili when bilibili: is typed, keeping what follows it", async () => {
    open("", withBilibili());
    const box = await screen.findByRole("combobox", { name: "Search" });

    await userEvent.type(box, "bilibili:BV1Xx");

    const scope = screen.getByRole("radiogroup", { name: "Search in" });
    expect(within(scope).getByRole("radio", { name: "Bilibili" })).toBeChecked();
    expect(box).toHaveValue("BV1Xx");
    expect(box).toHaveAttribute("placeholder", "Paste a Bilibili link or a BV or av code");
  });

  it("lists bilibili: among the tags to search by", async () => {
    open("", withBilibili());
    const box = await screen.findByRole("combobox", { name: "Search" });
    await userEvent.click(box);

    await userEvent.keyboard("{ArrowDown}");

    const listed = screen.getByRole("listbox", { name: "Search by" });
    await userEvent.click(within(listed).getByRole("option", { name: /^bilibili:/u }));
    expect(screen.getByRole("radio", { name: "Bilibili" })).toBeChecked();
  });

  it("goes back to the Library on Backspace in an empty box with Bilibili chosen", async () => {
    open("", withBilibili());
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
    const box = screen.getByRole("combobox", { name: "Search" });

    await userEvent.type(box, "{Backspace}");

    expect(screen.getByRole("radio", { name: "Library" })).toBeChecked();
  });

  it("keeps a bilibili: typed as a word where only the Library can be searched", async () => {
    open("");
    const box = await screen.findByRole("combobox", { name: "Search" });

    await userEvent.type(box, "bilibili:melt");

    expect(box).toHaveValue("bilibili:melt");
  });

  it("offers no choice of where to search when only the Library can be", async () => {
    open("");
    await screen.findByRole("button", { name: "Melt" });

    expect(screen.queryByRole("radiogroup", { name: "Search in" })).toBeNull();
  });
});

/** The favorites a server holding `LIBRARY` answers with, after any change to them. */
function withFavorites(favorites: {
  readonly artists?: readonly string[];
  readonly albums?: readonly (readonly [string, string])[];
}): Routes {
  const read = {
    artists: (favorites.artists ?? []).map((name) => ({ id: artistIdOf(name) })),
    albums: (favorites.albums ?? []).map(([artist, name]) => ({ artist, name })),
  };
  return {
    ...signedIn(LIBRARY),
    "GET /api/favorites": { body: read },
    // Each artist of the Library, favorited by its id.
    ...Object.fromEntries(
      [...new Set(LIBRARY.flatMap((track) => track.artist_ids))].map((id) => [
        `PUT /api/favorites/artists/${id}`,
        (body: unknown) => {
          const { favorite } = body as { favorite: boolean };
          return { body: { ...read, artists: favorite ? [...read.artists, { id }] : [] } };
        },
      ]),
    ),
    "PUT /api/albums/favorite": (body) => {
      const { artist, name, favorite } = body as {
        artist: string;
        name: string;
        favorite: boolean;
      };
      return { body: { ...read, albums: favorite ? [...read.albums, { artist, name }] : [] } };
    },
  };
}

describe("an artist's page", () => {
  /**
   * The routes of `LIBRARY` with *ryo* linked to the composer MusicBrainz knows, or not,
   * shown as `shownAs` when the household chose a name for it, with `photo` its photo's cover.
   */
  const withRyo = (
    linked: boolean,
    shownAs: string | null = null,
    photo: string | null = null,
  ): Routes => ({
    ...signedIn(LIBRARY, [favoritesPlaylistOf([1])]),
    "GET /api/artist-names": {
      body: {
        names: [linked ? artistNameOf("ryo", "ryo-id") : artistNameOf("ryo")],
        artists: [
          knownArtistOf("ryo-id", "ryo", {
            sort_name: "ryo",
            disambiguation: "supercell composer",
            country: "JP",
            aliases: [{ name: "supercell", locale: null, primary: false }],
            shown_as: shownAs,
            photo,
          }),
        ],
      },
    },
  });

  it("says who a linked artist is, and links it to MusicBrainz", async () => {
    open("#/artist?name=ryo", withRyo(true));

    const about = await screen.findByRole("region", { name: "About the artist" });
    expect(await within(about).findByText("ryo (supercell composer, JP)")).toBeInTheDocument();
    expect(within(about).getByRole("link", { name: "MusicBrainz" })).toHaveAttribute(
      "href",
      "https://musicbrainz.org/artist/ryo-id",
    );
  });

  it("offers to link an artist name not linked yet", async () => {
    open("#/artist?name=ryo", withRyo(false));

    const about = await screen.findByRole("region", { name: "About the artist" });
    expect(await within(about).findByRole("link", { name: "Link it to an artist" })).toBeVisible();
    expect(within(about).queryByRole("link", { name: "MusicBrainz" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
  });

  it("adds a photo and opens details for an unlinked Library artist", async () => {
    const id = artistIdOf("ryo");
    const { calls } = open(`#/artist?id=${id}`, {
      ...withRyo(false),
      "GET /api/artist-names": {
        body: { names: [artistNameOf("ryo")], artists: [], profiles: {} },
      },
      [`PUT /api/artists/${id}/photo`]: { status: 204 },
    });
    const user = userEvent.setup();
    const add = await screen.findByRole("button", { name: "Add a photo…" });
    await user.click(add);
    const editor = within(await screen.findByRole("dialog", { name: "Add a photo" }));
    expect(editor.getAllByRole("tab").map((tab) => tab.textContent.trim())).toEqual(["Upload"]);
    await user.upload(
      editor.getByLabelText("Choose a photo file"),
      new File(["photo"], "artist.jpg", { type: "image/jpeg" }),
    );
    await user.click(editor.getByRole("button", { name: "Use this photo" }));
    await waitFor(() => {
      expect(calls).toContain(`PUT /api/artists/${id}/photo`);
      expect(screen.queryByRole("dialog", { name: "Add a photo" })).toBeNull();
    });

    await user.click(screen.getByRole("button", { name: "Edit details" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit artist" }));
    expect(details.getByRole("combobox", { name: /Shown as/u })).toBeEnabled();
    expect(details.queryByRole("button", { name: "Ask AI" })).toBeNull();
  });

  it("uses the artist's server roster and waits for consent even with direct album matching", async () => {
    const id = artistIdOf("ryo");
    const url = `/api/artists/${id}/lyrics-match`;
    const roster = [
      { id: 1, title: "Melt" },
      { id: 999, title: "New collaboration" },
    ];
    const started: unknown[] = [];
    const { calls } = open(`#/artist?id=${id}`, {
      ...withRyo(false),
      "GET /api/features": {
        body: { multiple_accounts: false, providers: {}, ai_set_up: true },
      },
      "GET /api/artist-names": {
        body: { names: [artistNameOf("ryo")], artists: [], profiles: {} },
      },
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: "direct", revision: 1 } },
      [`GET ${url}`]: { body: { songs: roster, matches: [] } },
      [`POST ${url}`]: (body) => {
        started.push(body);
        return { status: 202, body: [] };
      },
    });

    const match = await screen.findByRole("button", { name: "Auto-Match lyrics" });
    expect(match.closest(".picture-tools")).toContainElement(
      screen.getByRole("button", { name: "Edit details" }),
    );
    expect(calls).not.toContain(`GET ${url}`);
    await userEvent.click(match);
    const dialog = within(await screen.findByRole("dialog", { name: "Match lyrics" }));
    const confirm = await dialog.findByRole("button", { name: "Start matching" });
    expect(dialog.getByText("New collaboration")).toBeVisible();
    expect(started).toEqual([]);
    await userEvent.click(confirm);

    expect(started).toEqual([{ account_id: 1, songs: [1, 999], confirmed: true }]);
  });

  it("offers no edits from an artist URL whose Library identity was retired", async () => {
    open("#/artist?id=retired&name=ryo", withRyo(true));

    await screen.findByRole("button", { name: "Melt" });
    expect(screen.queryByRole("button", { name: "Add a photo…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit details" })).toBeNull();
  });

  it("uses the bound artist's local profile instead of a stale MusicBrainz link", async () => {
    const id = artistIdOf("ryo");
    const linked = knownArtistOf("ryo-id", "Another ryo", { photo: "wrong-artist-photo" });
    open(`#/artist?id=${id}&name=ryo`, {
      ...withRyo(true),
      "GET /api/artist-names": {
        body: {
          names: [artistNameOf("ryo", linked.id)],
          artists: [linked],
          profiles: {
            [id]: {
              shown_as: null,
              about: "Local artist note.",
              photo: null,
              musicbrainz_id: null,
            },
          },
        },
      },
    });

    expect(await screen.findByText("Local artist note.")).toBeVisible();
    expect(screen.getByRole("img", { name: "Album covers of ryo" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "MusicBrainz" })).toBeNull();
  });

  it("is named as the household chose, and edits the linked artist", async () => {
    open("#/artist?name=ryo", withRyo(true, "supercell"));

    expect(await screen.findByRole("heading", { level: 2, name: "supercell" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Edit details" }));

    expect(screen.getByRole("dialog", { name: "Edit artist" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: /Shown as/u })).toHaveValue("supercell");
  });

  it("shows a linked artist's photo on its Artists tile, and an initial on one without", async () => {
    open("#/artists", withRyo(true, null, "ryo-photo"));

    const ryo = await screen.findByRole("link", { name: /ryo/u });
    await waitFor(() => {
      expect(ryo.querySelector(".avatar img")).toHaveAttribute(
        "src",
        "/api/covers/ryo-photo?size=medium&recipe=2",
      );
    });
    const unlinked = screen.getByRole("link", { name: /ルワン/u });
    expect(unlinked.querySelector(".avatar img")).toBeNull();
    expect(unlinked.querySelector(".avatar")).toHaveTextContent("ル");
  });

  it("shows a linked artist's photo beside it among the search's suggestions", async () => {
    open("", withRyo(true, null, "ryo-photo"));
    await screen.findByRole("button", { name: "Melt" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "ryo");

    const ryo = await screen.findByRole("option", { name: "ryo 2 songs" });
    // The artist names, which hold the photo, are read once the page is idle.
    await waitFor(() => {
      expect(ryo.querySelector("img")).toHaveAttribute(
        "src",
        "/api/covers/ryo-photo?size=small&recipe=2",
      );
    });
  });

  it("shows each namesake's picture beside its own search suggestion", async () => {
    open("", {
      ...signedIn(twoJaysSongs()),
      "GET /api/artist-names": {
        body: {
          ...twoJaysNames(),
          profiles: {
            [artistIdOf("Jay")]: {
              shown_as: "Jay the pianist",
              about: null,
              photo: "jay-piano",
              musicbrainz_id: null,
            },
            [OTHER_JAY]: {
              shown_as: "Jay the singer",
              about: null,
              photo: "jay-voice",
              musicbrainz_id: null,
            },
          },
        },
      },
    });
    await screen.findByRole("button", { name: "Blue Night" });

    await userEvent.type(screen.getByRole("combobox", { name: "Search" }), "Jay");

    const pianist = await screen.findByRole("option", { name: /Jay the pianist/u });
    const singer = await screen.findByRole("option", { name: /Jay the singer/u });
    expect(pianist.querySelector("img")).toHaveAttribute(
      "src",
      "/api/covers/jay-piano?size=small&recipe=2",
    );
    expect(singer.querySelector("img")).toHaveAttribute(
      "src",
      "/api/covers/jay-voice?size=small&recipe=2",
    );
  });

  it("opens by the id of the Library's artist, headed by the name its songs write", async () => {
    open(`#/artist?id=${artistIdOf("ryo")}`, withRyo(false));

    expect(await screen.findByRole("heading", { level: 2, name: "ryo" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Favorite artist ryo" })).toBeInTheDocument();
  });

  it("still opens by the name alone, as links made before ids do", async () => {
    open("#/artist?name=RYO", withRyo(false));

    expect(await screen.findByRole("heading", { level: 2, name: "RYO" })).toBeVisible();
  });

  it("is opened from the Artists by the name its songs write, and keeps its heart", async () => {
    open("#/artists", {
      ...withRyo(true, "Ryo the composer"),
      "GET /api/favorites": { body: { artists: [{ id: artistIdOf("ryo") }], albums: [] } },
    });

    const tile = await screen.findByRole("link", { name: /Favorite.*Ryo the composer/u });
    expect(tile).toHaveAttribute("href", `#/artist?id=${artistIdOf("ryo")}&name=ryo`);
    await userEvent.click(tile);

    expect(
      await screen.findByRole("heading", { level: 2, name: "Ryo the composer" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Favorite artist Ryo the composer" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});

describe("two artists of one name", () => {
  /** A Library with a song by each artist called Jay. */
  const twoJays = (): Routes => ({
    ...signedIn(twoJaysSongs(), [favoritesPlaylistOf([])]),
    "GET /api/artist-names": { body: twoJaysNames() },
  });

  it("uses the bound artist in an inherited album heading and the chooser for an explicit credit", async () => {
    open("#/album?artist=Jay&name=Blue+Night", {
      ...twoJays(),
      "GET /api/tracks": {
        body: [
          ...twoJaysSongs(),
          trackOf(3, "Guest song", { artist: "Guest", album: "Tribute", album_artist: "Jay" }),
        ],
      },
    });

    const album = await screen.findByRole("heading", { name: "Blue Night" });
    const heading = album.closest("header");
    if (!heading) throw new Error("Expected the album heading in a header.");
    await userEvent.click(within(heading).getByRole("link", { name: "Jay" }));

    expect(await screen.findByRole("heading", { name: "Jay", level: 2 })).toBeVisible();
    expect(location.hash).toBe(`#/artist?id=${OTHER_JAY}&name=Jay`);
    await waitFor(() => {
      expect(songs()).toEqual(["Blue Night"]);
    });
    act(() => {
      location.hash = "#/album?artist=Jay&name=Tribute";
    });
    expect(await screen.findByRole("heading", { name: "Tribute" })).toBeVisible();

    await userEvent.click(screen.getByRole("link", { name: "Jay" }));

    expect(await screen.findByRole("heading", { name: "Which Jay?" })).toBeVisible();
  });

  it("are listed apart among the artists, each by the album its songs are on", async () => {
    open("#/artists", twoJays());

    const other = await screen.findByRole("link", { name: /Jay.*on Blue Night/u });
    expect(other).toHaveAttribute("href", `#/artist?id=${OTHER_JAY}&name=Jay`);
    expect(screen.getByRole("link", { name: /Jay.*on Jay/u })).toHaveAttribute(
      "href",
      `#/artist?id=${artistIdOf("Jay")}&name=Jay`,
    );
  });

  it("each open a page of their own songs", async () => {
    open(`#/artist?id=${OTHER_JAY}&name=Jay`, twoJays());

    expect(await screen.findByRole("heading", { level: 2, name: "Jay" })).toBeVisible();
    await waitFor(() => {
      expect(songs()).toEqual(["Blue Night"]);
    });
  });

  it("are asked between when a link names only the name, the one it named first first", async () => {
    open("#/artist?name=Jay", twoJays());

    expect(await screen.findByRole("heading", { level: 2, name: "Which Jay?" })).toBeVisible();
    const choices = within(screen.getByRole("list", { name: "Artists called Jay" }));
    expect(choices.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      `#/artist?id=${artistIdOf("Jay")}&name=Jay`,
      `#/artist?id=${OTHER_JAY}&name=Jay`,
    ]);
  });

  it("open the page of the one chosen", async () => {
    open("#/artist?name=Jay", twoJays());

    await userEvent.click(await screen.findByRole("link", { name: /Jay.*on Blue Night/u }));

    expect(await screen.findByRole("heading", { level: 2, name: "Jay" })).toBeVisible();
    await waitFor(() => {
      expect(songs()).toEqual(["Blue Night"]);
    });
  });
});

describe("favorite artists and albums", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("favorites an artist from its heading, and marks it among the artists", async () => {
    const { calls } = open("#/artist?name=ryo", withFavorites({}));

    await userEvent.click(await screen.findByRole("button", { name: "Favorite artist ryo" }));

    expect(screen.getByRole("button", { name: "Favorite artist ryo" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(calls).toContain(`PUT /api/favorites/artists/${artistIdOf("ryo")}`);
    await userEvent.click(within(screen.getByRole("main")).getByRole("link", { name: "Artists" }));
    expect(await screen.findByRole("link", { name: /Favorite.*ryo/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ルワン/ })).not.toHaveAccessibleName(/Favorite/);
  });

  it("shows an album the server keeps as a favorite, and takes its heart back", async () => {
    open("#/albums", withFavorites({ albums: [["ryo", "Supercell"]] }));

    await userEvent.click(await screen.findByRole("link", { name: /Favorite.*Supercell/ }));
    const heart = await screen.findByRole("button", { name: "Favorite album Supercell" });
    await userEvent.click(heart);

    expect(heart).toHaveAttribute("aria-pressed", "false");
  });

  it("suggests favoriting an artist whose songs the Account loves, once", async () => {
    const loved = LIBRARY.map((track) => ({ ...track, favorite: track.artist === "ryo" }));
    const routes = { ...withFavorites({}), "GET /api/tracks": { body: loved } };
    open("#/artist?name=ryo", routes);

    expect(await screen.findByText("2 songs you love")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Favorite artist ryo" })).toHaveAccessibleDescription(
      "2 songs you love",
    );
    cleanup();
    open("#/artist?name=ryo", routes);

    expect(
      await screen.findByRole("button", { name: "Favorite artist ryo" }),
    ).toHaveAccessibleDescription("Add “ryo” to favorites");
    expect(screen.queryByText("2 songs you love")).not.toBeInTheDocument();
  });

  it("offers no heart for an album with no name", async () => {
    const unnamed = [trackOf(1, "Demo", { artist: "ryo", album: "" })];
    open("#/album?artist=ryo&name=", {
      ...withFavorites({}),
      "GET /api/tracks": { body: unnamed },
    });

    const heading = await screen.findByRole("heading", { name: "Unknown album" });

    const header = heading.closest("header") ?? document.body;
    expect(within(header).queryByRole("button", { name: /^Favorite/ })).not.toBeInTheDocument();
    expect(within(header).getByRole("button", { name: "Edit details" })).toBeVisible();
  });
});

describe("a file split into songs", () => {
  /** *Bremen*, split into one song so far, and Melt; a Playlist holds the file whole. */
  const SPLIT = [
    trackOf(104, "Bremen", { split: true, duration_ms: 600_000 }),
    trackOf(154, "Intro", { segment_of: 104, duration_ms: 180_000 }),
    trackOf(1, "Melt"),
  ];
  const routes = () => signedIn(SPLIT, [playlistOf("p1", "Whole", [104, 1])]);

  it("is an item of the Library, its songs folded under it", async () => {
    open("", routes());

    await userEvent.click(await screen.findByRole("button", { name: "Show the songs of Bremen" }));

    expect(songs()).toEqual(["Bremen", "Intro", "Melt"]);
  });

  it("gives way to its songs among an artist's songs", async () => {
    open("#/artist?name=The%20Band", routes());

    expect(await screen.findByRole("button", { name: "Intro" })).toBeInTheDocument();
    expect(songs()).toEqual(["Intro", "Melt"]);
  });

  it("still plays whole in a Playlist that held it before it was split", async () => {
    open("#/playlists", routes());
    await screen.findByRole("link", { name: /^Whole/u });

    const links = within(await screen.findByRole("list", { name: "Playlists" })).getAllByRole(
      "link",
    );
    expect(links.map((link) => link.textContent)).toContain("Whole2 songs, 13 min");
  });
});

describe("an album's page", () => {
  it("links its artist to the artist's page", async () => {
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }));
    const heading = await screen.findByRole("heading", { level: 2, name: "Supercell" });

    await userEvent.click(
      within(heading.closest("header") ?? document.body).getByRole("link", { name: "ryo" }),
    );

    expect(await screen.findByRole("heading", { level: 2, name: "ryo" })).toBeVisible();
  });
});

describe("an album's page header", () => {
  /** *Supercell* by ryo: Melt and Shiver from 2009, Bless from 2010. */
  const SUPERCELL = [
    trackOf(1, "Melt", { artist: "ryo", album: "Supercell", year: 2009, duration_ms: 300_000 }),
    trackOf(2, "Shiver", { artist: "ryo", album: "Supercell", year: 2009, duration_ms: 240_000 }),
    trackOf(3, "Bless", { artist: "ryo", album: "Supercell", year: 2010, duration_ms: 360_000 }),
  ];
  const header = async () => {
    const heading = await screen.findByRole("heading", { level: 2, name: "Supercell" });
    return within(heading.closest("header") ?? document.body);
  };

  it("names its year under its artist, the year most of its songs give", async () => {
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), signedIn(SUPERCELL));

    expect((await header()).getByText("2009")).toBeVisible();
  });

  it("names no year when none of its songs gives one", async () => {
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }));

    expect((await header()).queryByText(/^\d{4}$/u)).not.toBeInTheDocument();
  });

  it("plays the album from Play in its header", async () => {
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), signedIn(SUPERCELL));

    await userEvent.click((await header()).getByRole("button", { name: "Play all" }));

    const queue = screen.getByRole("region", { name: "Up next" });
    expect(
      within(queue)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".entry-title")?.textContent),
    ).toEqual(["Shiver", "Bless"]);
  });

  it("says how many songs it holds and how long they last under its songs, not its title", async () => {
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), signedIn(SUPERCELL));

    expect((await header()).queryByText("3 songs, 15 min")).not.toBeInTheDocument();
    const length = screen.getByText("3 songs, 15 min");
    expect(
      screen.getByRole("table").compareDocumentPosition(length) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("editing an album from its page", () => {
  it("sets what is typed on every song of an album of songs of their own", async () => {
    const sent: unknown[] = [];
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(LIBRARY),
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 2 } };
      },
    });

    await userEvent.click(await screen.findByRole("button", { name: "Edit details" }));
    const editor = await screen.findByRole("dialog", { name: "Edit album" });
    await userEvent.type(within(editor).getByRole("textbox", { name: "Genre" }), "J-Pop");
    await userEvent.click(within(editor).getByRole("button", { name: "Save" }));

    expect(sent).toEqual([{ track_ids: [1, 2], values: { genre: "J-Pop" } }]);
  });

  it("uploads a cover to the first song, then gives every song that cover", async () => {
    const sent: unknown[] = [];
    const { calls } = open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(LIBRARY),
      "PUT /api/tracks/1/cover": { body: detailsOf(1, { cover: "cover-up" }) },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 2 } };
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: "Edit details" }));
    const album = within(await screen.findByRole("dialog", { name: "Edit album" }));
    await userEvent.click(album.getByRole("button", { name: "Add album cover…" }));
    const editor = within(await screen.findByRole("dialog", { name: "Add album cover" }));

    await userEvent.upload(
      editor.getByLabelText("Choose a cover file"),
      new File(["png"], "Supercell.png", { type: "image/png" }),
    );
    await userEvent.click(await editor.findByRole("button", { name: "Use this cover" }));

    await waitFor(() => {
      expect(sent).toEqual([{ track_ids: [1, 2], values: { cover: "cover-up" } }]);
    });
    expect(calls).toContain("PUT /api/tracks/1/cover");
  });

  it("uploads a cover from the album's own cover, giving every song that cover", async () => {
    const sent: unknown[] = [];
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(LIBRARY),
      "PUT /api/tracks/1/cover": { body: detailsOf(1, { cover: "cover-up" }) },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 2 } };
      },
    });
    const about = within(await screen.findByRole("region", { name: "About the album" }));
    await userEvent.click(about.getByRole("button", { name: "Add album cover…" }));
    const editor = within(await screen.findByRole("dialog", { name: "Add album cover" }));

    await userEvent.upload(
      editor.getByLabelText("Choose a cover file"),
      new File(["png"], "Supercell.png", { type: "image/png" }),
    );
    await userEvent.click(await editor.findByRole("button", { name: "Use this cover" }));

    await waitFor(() => {
      expect(sent).toEqual([{ track_ids: [1, 2], values: { cover: "cover-up" } }]);
    });
  });

  it("uses a suggested cover on all album songs and names the album in the confirmation", async () => {
    const sent: unknown[] = [];
    open(hrefOf({ view: "album", artist: "ryo", name: "Supercell" }), {
      ...signedIn(LIBRARY),
      "GET /api/album-covers?album=Supercell&artist=ryo": {
        body: albumCoversOf(["suggested-cover"], { suggested: "suggested-cover" }),
      },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 2 } };
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Use the suggested cover of Supercell" }),
    );

    expect(await screen.findByText("Used the cover for “Supercell”.")).toBeVisible();
    expect(sent).toEqual([{ track_ids: [1, 2], values: { cover: "suggested-cover" } }]);
  });

  it("shows the disc field for the selected release and not another release with the same name", async () => {
    const song = trackOf(1, "Opening", { artist: "Singer", album_artist: "Trio", album: "Live" });
    const later = trackOf(2, "Encore", {
      artist: "Guest",
      album_artist: "Trio",
      album: "Live",
      disc_number: 2,
    });
    open("#/library", {
      ...signedIn([song, later]),
      "GET /api/tracks/1/details": {
        body: detailsOf(1, { title: song.title, album: "Live", album_artist: "Trio" }),
      },
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions for Opening" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await details.findByText("Album", { selector: ".detail-fold-title" }));
    expect(details.getByRole("spinbutton", { name: "Disc number" })).toHaveValue(null);
    const artist = details.getByRole("textbox", { name: "Album artist" });
    await user.clear(artist);
    await user.type(artist, "Other artist");

    expect(details.queryByRole("spinbutton", { name: "Disc number" })).not.toBeInTheDocument();
    expect(details.getByRole("button", { name: "Add disc number" })).toBeVisible();
  });

  it("does not use the song's saved disc after a draft album edit hides it", async () => {
    const song = trackOf(1, "Opening", { artist: "Trio", album: "live", disc_number: 2 });
    open("#/library", {
      ...signedIn([song]),
      "GET /api/tracks/1/details": {
        body: detailsOf(
          1,
          {},
          { files: { title: "Opening", artist: "Trio", album: "live", disc_number: 2 } },
        ),
      },
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions for Opening" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await details.findByText("Album", { selector: ".detail-fold-title" }));
    expect(details.getByRole("spinbutton", { name: "Disc number" })).toHaveValue(2);
    const album = details.getByRole("textbox", { name: "Album" });
    await user.clear(album);
    await user.type(album, "Live");

    expect(details.queryByRole("spinbutton", { name: "Disc number" })).not.toBeInTheDocument();
    expect(details.getByRole("button", { name: "Add disc number" })).toBeVisible();
  });

  it("uses the draft artist credits for disc evidence when no album artist is set", async () => {
    const song = trackOf(1, "Opening", { artist: "Trio", album: "Live" });
    const later = trackOf(2, "Encore", { artist: "Trio & Guest", album: "Live", disc_number: 2 });
    open("#/library", {
      ...signedIn([song, later]),
      "GET /api/tracks/1/details": {
        body: detailsOf(1, { title: song.title, album: song.album, artist: song.artist }),
      },
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "More actions for Opening" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await details.findByText("Album", { selector: ".detail-fold-title" }));
    expect(details.getByRole("button", { name: "Add disc number" })).toBeVisible();
    await user.click(details.getByRole("button", { name: "More artists" }));
    await user.type(details.getByRole("textbox", { name: "Artists" }), "Guest{Enter}");

    expect(details.getByRole("spinbutton", { name: "Disc number" })).toHaveValue(null);
  });

  it("targets the current album when replacing a cover after saving track details", async () => {
    const song = trackOf(1, "Night Drive", { artist: "Trio", album: "Old Album" });
    const stayed = trackOf(2, "Old Song", { artist: "Trio", album: "Old Album" });
    const newAlbum = trackOf(3, "New Song", { artist: "Trio", album: "New Album" });
    let current = song;
    const sent: unknown[] = [];
    open("#/library", {
      ...signedIn([song, stayed, newAlbum]),
      "GET /api/tracks/1": () => ({ body: current }),
      "GET /api/tracks": () => ({ body: [current, stayed, newAlbum] }),
      "GET /api/tracks/1/details": () => ({
        body: detailsOf(1, {
          title: song.title,
          album: current.album,
          artist: song.artist,
          cover: "original-cover",
        }),
      }),
      "PUT /api/tracks/1/cover": { body: detailsOf(1, { cover: "new-cover" }) },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        current = { ...song, album: "New Album" };
        return { body: { changed: 1 } };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for Night Drive" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await details.findByText("Album", { selector: ".detail-fold-title" }));
    const album = details.getByRole("textbox", { name: "Album" });
    await user.clear(album);
    await user.type(album, "New Album");
    await user.click(details.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved the details of “Night Drive”.")).toBeInTheDocument();
    expect(
      await details.findByText("Cover changes apply immediately to the 2 songs of “New Album”."),
    ).toBeVisible();
    const language = render(<LanguageSelect />).getByRole("combobox", { name: "Language" });
    try {
      await user.selectOptions(language, "zh-Hans");

      expect(screen.getByText("已保存「Night Drive」的详情。")).toBeInTheDocument();
      expect(details.getByText("封面更改会立即应用到「New Album」的 2 首歌曲。")).toBeVisible();
    } finally {
      await user.selectOptions(language, "auto");
    }

    await user.click(details.getByRole("button", { name: "Replace album cover…" }));
    const coverEditor = await screen.findByRole("dialog", { name: "Replace album cover" });
    expect(coverEditor).toHaveAccessibleDescription(
      "New Album 2 songs Cover changes apply immediately to the 2 songs of “New Album”.",
    );
    const picture = within(coverEditor);
    await user.upload(
      picture.getByLabelText("Choose a cover file"),
      new File(["png"], "cover.png", { type: "image/png" }),
    );
    await user.click(await picture.findByRole("button", { name: "Use this cover" }));

    await waitFor(() => {
      expect(sent).toEqual([
        { track_ids: [1], values: { album: "New Album" } },
        { track_ids: [1, 3], values: { cover: "new-cover" } },
      ]);
    });
  });

  it.each([
    {
      parentAlbum: "",
      songAlbum: "Individual title",
      shownAlbum: "Live at Home",
      count: 2,
      year: 1984,
    },
    {
      parentAlbum: "",
      songAlbum: "Live at Home",
      shownAlbum: "Live at Home",
      count: 3,
      year: 2001,
    },
    { parentAlbum: "Home", songAlbum: "Home", shownAlbum: "Home", count: 3, year: 2001 },
  ])(
    "shows $shownAlbum and its $count songs when editing a segment cover",
    async ({ parentAlbum, songAlbum, shownAlbum, count, year }) => {
      const file = trackOf(9, "Live at Home", {
        artist: "Trio",
        album: parentAlbum,
        kind: "album",
        split: true,
        year: 1984,
      });
      const song = trackOf(11, "Opening", {
        artist: "Trio",
        album: songAlbum,
        segment_of: 9,
        year: 2001,
      });
      const next = trackOf(12, "Finale", { artist: "Trio", album: songAlbum, segment_of: 9 });
      const separate = trackOf(13, "Encore", { artist: "Trio", album: shownAlbum });
      open("#/library", {
        ...signedIn([file, song, next, separate]),
        "GET /api/tracks/11/details": {
          body: detailsOf(11, { title: song.title, album: song.album, artist: song.artist }),
        },
      });
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole("button", { name: "Show the songs of Live at Home" }),
      );
      await user.click(await screen.findByRole("button", { name: "More actions for Opening" }));
      await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
      const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
      await user.click(await details.findByRole("button", { name: "Add album cover…" }));

      const coverEditor = await screen.findByRole("dialog", { name: "Add album cover" });
      expect(coverEditor).toHaveAccessibleDescription(
        `${shownAlbum} ${String(count)} songs Release year: ${String(year)} Cover changes apply immediately to the parent album file. Removing the cover also clears this song's override.`,
      );
    },
  );

  it("does not borrow a count from songs matching the title of an unsplit album file", async () => {
    const file = trackOf(9, "Live at Home", {
      artist: "Trio",
      album: "",
      kind: "album",
      year: 1984,
    });
    const songs = [
      trackOf(11, "Opening", { artist: "Trio", album: "Live at Home", year: 2001 }),
      trackOf(12, "Finale", { artist: "Trio", album: "Live at Home", year: 2001 }),
    ];
    open("#/library", {
      ...signedIn([file, ...songs]),
      "GET /api/tracks/9/details": {
        body: detailsOf(9, { title: file.title, artist: file.artist }),
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for Live at Home" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    await user.click(await details.findByRole("button", { name: "Add album cover…" }));

    expect(
      await screen.findByRole("dialog", { name: "Add album cover" }),
    ).toHaveAccessibleDescription(
      "Live at Home Release year: 1984 Cover changes apply to this album immediately, without pressing Save.",
    );
  });

  it("refuses a cover change when different songs now share the album", async () => {
    const song = trackOf(1, "Night Drive", { artist: "Trio", album: "Home" });
    const second = trackOf(2, "Second", { artist: "Trio", album: "Home" });
    const third = trackOf(3, "Third", { artist: "Trio", album: "Away" });
    let moved = false;
    const { calls } = open("#/library", {
      ...signedIn([song, second, third]),
      "GET /api/tracks": () => ({
        body: moved
          ? [song, { ...second, album: "Away" }, { ...third, album: "Home" }]
          : [song, second, third],
      }),
      "GET /api/tracks/1/details": {
        body: detailsOf(1, { title: song.title, album: song.album, cover: "original-cover" }),
      },
      "POST /api/tracks/details": { body: { changed: 2 } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for Night Drive" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit details…" }));
    const details = within(await screen.findByRole("dialog", { name: "Edit details" }));
    const remove = await details.findByRole("button", { name: "Remove your album cover" });
    const language = render(<LanguageSelect />).getByRole("combobox", { name: "Language" });
    moved = true;

    try {
      await user.selectOptions(language, "zh-Hans");
      await user.click(remove);

      expect(await details.findByRole("alert")).toHaveTextContent(
        "封面的应用范围已更改。请查看最新范围后重试。",
      );
      expect(calls).not.toContain("POST /api/tracks/details");
    } finally {
      await user.selectOptions(language, "auto");
    }
  });

  it("does not apply an uploaded image to old album members when membership changes during upload", async () => {
    const first = trackOf(1, "First", { artist: "Trio", album: "Home" });
    const second = trackOf(2, "Second", { artist: "Trio", album: "Home" });
    const third = trackOf(3, "Third", { artist: "Trio", album: "Away" });
    let finishUpload: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finishUpload = resolve;
    });
    let moved = false;
    const { calls } = open(hrefOf({ view: "album", artist: "Trio", name: "Home" }), {
      ...signedIn([first, second, third]),
      "GET /api/tracks": () => ({
        body: moved
          ? [first, { ...second, album: "Away" }, { ...third, album: "Home" }]
          : [first, second, third],
      }),
      "PUT /api/tracks/1/cover": { after, body: detailsOf(1, { cover: "uploaded" }) },
      "POST /api/tracks/details": { body: { changed: 2 } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const album = within(await screen.findByRole("dialog", { name: "Edit album" }));
    await user.click(album.getByRole("button", { name: "Add album cover…" }));
    const picture = within(await screen.findByRole("dialog", { name: "Add album cover" }));
    await user.upload(
      picture.getByLabelText("Choose a cover file"),
      new File(["png"], "cover.png", { type: "image/png" }),
    );
    await user.click(await picture.findByRole("button", { name: "Use this cover" }));
    await waitFor(() => {
      expect(calls).toContain("PUT /api/tracks/1/cover");
    });

    moved = true;
    finishUpload();

    expect(await picture.findByRole("alert")).toHaveTextContent(
      "The image was uploaded to one track, but it was not applied to the rest of the album.",
    );
    expect(calls).not.toContain("POST /api/tracks/details");
  });

  it("lets a mixed album update its cover on just its listed songs", async () => {
    const tracks = [
      trackOf(9, "Home file", { artist: "Trio", album: "Home", kind: "album", split: true }),
      trackOf(11, "Opening", { artist: "Trio", album: "Home", segment_of: 9 }),
      trackOf(12, "Closing", { artist: "Trio", album: "Home", segment_of: 9 }),
      trackOf(30, "Encore", { artist: "Trio", album: "Home" }),
    ];
    const sent: unknown[] = [];
    const cover = { body: detailsOf(11, { cover: "new-cover" }) };
    open(hrefOf({ view: "album", artist: "Trio", name: "Home" }), {
      ...signedIn(tracks),
      "PUT /api/tracks/11/cover": cover,
      "PUT /api/tracks/12/cover": cover,
      "PUT /api/tracks/30/cover": cover,
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 3 } };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit details" }));
    const album = within(await screen.findByRole("dialog", { name: "Edit album" }));
    await user.click(album.getByRole("button", { name: "Add album cover…" }));
    const picture = within(await screen.findByRole("dialog", { name: "Add album cover" }));
    await user.upload(
      picture.getByLabelText("Choose a cover file"),
      new File(["png"], "cover.png", { type: "image/png" }),
    );

    await user.click(await picture.findByRole("button", { name: "Use this cover" }));

    await waitFor(() => {
      expect(sent).toEqual([{ track_ids: [11, 12, 30], values: { cover: "new-cover" } }]);
    });
  });

  it("uploads a cover to one split file and names the album in the confirmation", async () => {
    const sent: unknown[] = [];
    const jay = [
      trackOf(9, "Jay", {
        artist: "周杰伦",
        album: "Original title",
        kind: "album",
        split: true,
        year: 1999,
      }),
      trackOf(11, "可爱女人", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
      trackOf(12, "完美主义", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
    ];
    open(hrefOf({ view: "album", artist: "周杰伦", name: "Jay" }), {
      ...signedIn(jay),
      "PUT /api/tracks/9/cover": { body: detailsOf(9, { cover: "jay-cover" }) },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 1 } };
      },
    });
    const about = within(await screen.findByRole("region", { name: "About the album" }));
    await userEvent.click(about.getByRole("button", { name: "Add album cover…" }));
    const editor = within(await screen.findByRole("dialog", { name: "Add album cover" }));

    expect(editor.getByText("2 songs")).toBeVisible();
    expect(editor.queryByText(/Release year:/u)).not.toBeInTheDocument();
    await userEvent.upload(
      editor.getByLabelText("Choose a cover file"),
      new File(["png"], "Jay.png", { type: "image/png" }),
    );
    await userEvent.click(await editor.findByRole("button", { name: "Use this cover" }));

    expect(await screen.findByText("Used the cover for “Jay”.")).toBeVisible();
    expect(sent).toEqual([{ track_ids: [9], values: { cover: "jay-cover" } }]);
  });

  it("edits an album that is one split file as that file, in Edit details", async () => {
    const jay = [
      trackOf(9, "Jay", { artist: "周杰伦", album: "Jay", kind: "album", split: true }),
      trackOf(11, "可爱女人", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
      trackOf(12, "完美主义", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
    ];
    open(hrefOf({ view: "album", artist: "周杰伦", name: "Jay" }), {
      ...signedIn(jay),
      "GET /api/tracks/9/details": { body: detailsOf(9) },
    });

    await userEvent.click(await screen.findByRole("button", { name: "Edit details" }));

    const editor = await screen.findByRole("dialog", { name: "Edit details" });
    expect(within(editor).queryByRole("button", { name: /^Save to/ })).not.toBeInTheDocument();
  });

  it("goes back from a song's Edit songs to that song's own details, its lyrics a click away", async () => {
    const jay = [
      trackOf(9, "Jay", { artist: "周杰伦", album: "Jay", kind: "album", split: true }),
      trackOf(11, "可爱女人", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
      trackOf(12, "完美主义", { artist: "周杰伦", album: "Jay", segment_of: 9 }),
    ];
    open(hrefOf({ view: "album", artist: "周杰伦", name: "Jay" }), {
      ...signedIn(jay),
      "GET /api/tracks/9/details": { body: detailsOf(9) },
      "GET /api/tracks/11/details": { body: detailsOf(11) },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "More actions for 可爱女人" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit songs…" }));
    const editor = await screen.findByRole("dialog");
    const back = await within(editor).findByRole("button", { name: "Details" });

    await user.click(back);

    expect(await within(editor).findByRole("button", { name: "Lyrics" })).toBeVisible();
  });
});

describe("showing a song in the Library", () => {
  it("moves to the song asked for, and leaves it out of the address once shown", async () => {
    open("#/library?focus=3");

    const title = await screen.findByRole("button", { name: "クジラ" });

    await waitFor(() => {
      expect(title).toHaveFocus();
    });
    expect(location.hash).toBe("#/library");
  });
});

describe("the Downloads workspace", () => {
  /**
   * `LIBRARY` with Night Drive downloading, 42% done, Mixtape waiting for Online, and
   * Long Road preparing, and Slow Train waiting for its next attempt.
   */
  function downloading(): Routes {
    return {
      ...signedIn([
        ...LIBRARY,
        trackOf(4, "Night Drive", {
          artist: "Blue Room",
          video: "https://www.bilibili.com/video/BV17x411w7KC?p=2",
        }),
        trackOf(5, "Mixtape", { artist: "Blue Room" }),
        trackOf(6, "Long Road", { artist: "Blue Room" }),
        trackOf(7, "Slow Train", { artist: "Blue Room" }),
      ]),
      "GET /api/downloads": {
        body: [
          downloadUnderWayOf(4, {
            requested_by: ALICE.id,
            state: "running",
            progress: { fraction: 0.42, message: "" },
          }),
          downloadUnderWayOf(5, { requested_by: 2, waits_for_online: true }),
          downloadUnderWayOf(6, { state: "running" }),
          downloadUnderWayOf(7, {
            retry_at: "2026-11-25T06:00:00Z",
            failure_message: "Bilibili refused the request (403).",
          }),
        ],
      },
    };
  }

  it("opens the old Downloaded bookmark and switches panels with the keyboard", async () => {
    open("#/downloaded", downloading());
    const workspace = within(await screen.findByRole("tablist", { name: "Downloads" }));
    const saved = screen.getByRole("tabpanel", { name: "Downloaded" });
    expect(workspace.getByRole("tab", { name: "Downloaded", selected: true })).toHaveFocus();
    expect(within(saved).getByRole("button", { name: "Shiver" })).toBeVisible();
    expect(screen.queryByRole("tabpanel", { name: "Downloading" })).not.toBeInTheDocument();

    const downloadedTab = workspace.getByRole("tab", { name: "Downloaded" });
    expect(fireEvent.keyDown(downloadedTab, { key: "ArrowLeft", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(downloadedTab, { key: "Home", ctrlKey: true })).toBe(true);
    expect(location.hash).toBe("#/downloaded");

    await userEvent.keyboard("{ArrowRight}");

    await waitFor(() => {
      expect(workspace.getByRole("tab", { name: "Downloading", selected: true })).toHaveFocus();
    });
    expect(location.hash).toBe("#/downloads?section=downloading");
    expect(screen.getByRole("tabpanel", { name: "Downloading" })).toBeVisible();
    expect(screen.queryByRole("tabpanel", { name: "Downloaded" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Search" })).not.toBeInTheDocument();
  });

  it("focuses global Bilibili search without opening results or submitting a lookup", async () => {
    const { calls } = open("#/downloads", withBilibili());
    const workspace = within(
      await screen.findByRole("navigation", { name: "Downloads shortcuts" }),
    );
    const search = await workspace.findByRole("button", { name: "Search" });
    const box = screen.getByRole("combobox", { name: "Search" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.change(box, { target: { value: "Melt" } });
      fireEvent.click(search);
      act(() => {
        vi.advanceTimersByTime(500);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(screen.getByRole("radio", { name: "Bilibili" })).toBeChecked();
    expect(box).toHaveFocus();
    expect(box).toHaveValue("");
    expect(location.hash).toBe("#/downloads");
    expect(calls).not.toContain("POST /api/links/lookups");
  });

  it("uses the regular Downloaded table sorting instead of the activity filter", async () => {
    open(
      "#/downloads?section=saved",
      signedIn([
        trackOf(1, "Alpha", { downloaded: true, downloaded_at: "2026-11-01T00:00:00Z" }),
        trackOf(2, "Zebra", { downloaded: true, downloaded_at: "2026-12-01T00:00:00Z" }),
      ]),
    );
    const saved = within(await screen.findByRole("tabpanel", { name: "Downloaded" }));
    expect(saved.getByText("Filter")).toBeVisible();
    expect(saved.getByText("Columns")).toBeVisible();
    expect(saved.getByLabelText("Group by")).toBeVisible();
    expect(saved.getAllByRole("row")[1]).toHaveTextContent("Zebra");

    await userEvent.click(saved.getByRole("button", { name: "Title" }));

    await userEvent.click(screen.getByRole("tab", { name: "Downloading" }));
    await userEvent.type(
      await screen.findByRole("searchbox", { name: "Filter activity" }),
      "unrelated",
    );
    await userEvent.click(screen.getByRole("tab", { name: "Downloaded" }));
    await screen.findByRole("tab", { name: "Downloaded", selected: true });

    expect(screen.queryByRole("searchbox", { name: "Filter activity" })).not.toBeInTheDocument();
    expect(saved.getAllByRole("row")[1]).toHaveTextContent("Alpha");
    expect(saved.getAllByRole("row")[2]).toHaveTextContent("Zebra");
  });

  it("puts a newly completed download first without reopening the page", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const saved = trackOf(1, "First recording", {
      downloaded: true,
      downloaded_at: "2026-11-01T00:00:00Z",
    });
    const waiting = trackOf(2, "Second recording");
    let completed = false;
    open("#/downloads?section=downloaded", {
      ...signedIn([saved, waiting]),
      "GET /api/tracks": () => ({
        body: [
          saved,
          completed
            ? { ...waiting, downloaded: true, downloaded_at: "2026-12-01T00:00:00Z" }
            : waiting,
        ],
      }),
    });
    const section = within(await screen.findByRole("tabpanel", { name: "Downloaded" }));
    expect(section.queryByRole("button", { name: "Second recording" })).not.toBeInTheDocument();

    completed = true;
    act(() => {
      stream().send("job", { id: 504, kind: "download_source", state: "succeeded" });
    });

    expect(await section.findByRole("button", { name: "Second recording" })).toBeVisible();
    expect(section.getAllByRole("row")[1]).toHaveTextContent("Second recording");
  });

  it("shows only basic track information and download actions for a failed album", async () => {
    open(
      "#/downloads?section=attention",
      signedIn([
        trackOf(1, "Saved song", { downloaded: true }),
        trackOf(2, "Failed album", {
          artist: "Blue Room",
          kind: "album",
          duration_ms: 604_000,
          rating: 5,
          has_lyrics: true,
          download_failed: true,
          download_failure_job_id: 17,
        }),
      ]),
    );
    const attention = within(await screen.findByRole("tabpanel", { name: "Action needed" }));
    expect(attention.getByText("Failed album")).toBeVisible();
    expect(attention.getByText("Blue Room")).toBeVisible();
    expect(attention.getByText("Download failed")).toBeVisible();
    expect(
      attention.getByRole("button", { name: /^Download failed.*Failed album/u }),
    ).toBeVisible();
    expect(attention.queryByRole("table")).not.toBeInTheDocument();
    expect(attention.queryByText("10:04")).not.toBeInTheDocument();
    expect(
      attention.queryByRole("button", { name: /Play|Shuffle|Favorite|Rate|More actions/u }),
    ).not.toBeInTheDocument();
  });

  it("keeps the lookup bookmark in place when results cannot be read and retries in place", async () => {
    let unavailable = true;
    open("#/downloads?section=find", {
      ...signedIn([]),
      "GET /api/links/lookups": () => (unavailable ? { status: 503 } : { body: [] }),
    });
    const choices = within(await screen.findByRole("region", { name: "Awaiting your choice" }));
    expect(await choices.findByRole("alert")).toHaveTextContent("Could not read video lookups.");
    expect(choices.queryByText("No unfinished video lookups.")).not.toBeInTheDocument();
    unavailable = false;

    await userEvent.click(choices.getByRole("button", { name: "Retry" }));

    expect(await choices.findByText("No unfinished video lookups.")).toBeVisible();
    expect(choices.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps an inspector for a finished job and restores the filter and activity focus", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    open("#/downloads", {
      ...downloading(),
      "GET /api/downloads/504/diagnostics": {
        body: {
          version: 1,
          job_id: 504,
          state: "running",
          has_saved_audio: false,
          attempts: 1,
          max_attempts: 3,
          waits_for_online: false,
          retry_at: null,
          hold: null,
          reason: null,
          http_status: null,
          events: [],
        },
      },
    });
    const filter = await screen.findByRole("searchbox", { name: "Filter activity" });
    await userEvent.type(filter, "Night");
    const details = await screen.findByRole("button", { name: "Download details for Night Drive" });
    expect(screen.queryByText("Mixtape")).not.toBeInTheDocument();

    await userEvent.click(details);
    await userEvent.click(screen.getByRole("button", { name: "Back to activity" }));
    expect(details).toHaveFocus();
    await userEvent.click(details);
    const inspector = within(screen.getByRole("region", { name: "Download details" }));
    await inspector.findByText("Job 504");
    act(() => {
      stream().send("job", { id: 504, kind: "download_source", state: "succeeded" });
    });

    expect(inspector.getByText("Job 504")).toBeVisible();
    await userEvent.click(inspector.getByRole("button", { name: "Back to activity" }));
    expect(screen.getByRole("tab", { name: "Downloading", selected: true })).toHaveFocus();
    expect(filter).toHaveValue("Night");
    const active = within(screen.getByRole("tabpanel", { name: "Downloading" }));
    expect(active.getByText("No downloads match this filter.")).toBeVisible();
  });

  it("opens the old Storage bookmark and keeps the folder available if usage fails for a member", async () => {
    const { calls } = open("#/downloads?section=storage", {
      ...signedIn(LIBRARY),
      "GET /api/me": { body: { ...ALICE, role: "member" } },
      "GET /api/storage/folder": { body: { path: "~/Music/Downloads", can_show: false } },
      "GET /api/storage": { status: 503, body: { detail: "Could not read usage." } },
    });

    const storage = within(await screen.findByRole("region", { name: "Downloads and storage" }));

    expect(storage.getByRole("button", { name: "Downloads and storage" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(await storage.findByText("~/Music/Downloads")).toBeVisible();
    expect(storage.getByRole("button", { name: "Copy the folder's path" })).toBeVisible();
    expect(storage.queryByRole("button", { name: "Show in Finder" })).not.toBeInTheDocument();
    expect(storage.queryByRole("region", { name: "Server storage" })).not.toBeInTheDocument();
    expect(calls).not.toContain("GET /api/storage/inspection");
  });

  it("takes an administrator to the existing storage controls and managed measurements", async () => {
    open("#/downloads", {
      ...signedIn(LIBRARY),
      "GET /api/storage/folder": { body: { path: "~/Music/Downloads", can_show: true } },
      "GET /api/storage/inspection": {
        body: {
          downloads: 4096,
          cache: 0,
          covers: 0,
          thumbnails: 0,
          database: 0,
          database_companions: 0,
          configuration: 0,
          multiple_accounts: false,
          safe_mode: false,
          wal_enabled: true,
        },
      },
    });

    await userEvent.click(await screen.findByRole("link", { name: "Inspect storage" }));

    const storage = within(await screen.findByRole("region", { name: "Downloads and storage" }));
    expect(location.hash).toBe("#/settings?section=storage");
    expect(await storage.findByRole("button", { name: "Show in Finder" })).toBeVisible();
    expect(await storage.findByText(/occupied by managed files/u)).toHaveTextContent("4");
  });

  it("allows a member to inspect their own failed job, but not another account's", async () => {
    const mine = trackOf(7, "My take", { download_failed: true, download_failure_job_id: 17 });
    const other = trackOf(8, "Other take", {
      site: "bilibili",
      download_failed: true,
      download_failure_job_id: 18,
    });
    const { calls } = open("#/downloads?section=attention", {
      ...signedIn([mine, other]),
      "GET /api/me": { body: { ...ALICE, role: "member" } },
      "GET /api/jobs/17": { body: { id: 17, state: "failed", requested_by: ALICE.id } },
      "GET /api/jobs/18": { body: { id: 18, state: "failed", requested_by: 2 } },
      "GET /api/tracks/7/download": {
        body: { ...downloadOf(7, "failed", "The download failed."), job_id: 17 },
      },
      "GET /api/tracks/8/download": {
        body: { ...downloadOf(8, "failed", "The download failed."), job_id: 18 },
      },
    });
    await userEvent.click(
      await screen.findByRole("button", { name: /^Download failed.*My take/u }),
    );
    expect(await screen.findByRole("menuitem", { name: "Download details" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /^Download failed.*Other take/u }));
    const menu = within(screen.getByRole("menu"));
    await menu.findByText("The download failed.");

    expect(menu.queryByRole("menuitem", { name: "Download details" })).not.toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Retry download" })).not.toBeInTheDocument();
    expect(calls).not.toContain("GET /api/downloads/18/diagnostics");
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("button", { name: "More actions for Other take" }),
    ).not.toBeInTheDocument();
  });

  it("continues a saved lookup without leaving the page, then reviews its saved result", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const queued = { id: 8, state: "queued", label: "Night Drive", message: "", result: null };
    let saved: (typeof queued | (Omit<typeof queued, "state"> & { state: "succeeded" }))[] = [];
    const { calls } = open("#/library", {
      ...withBilibili(),
      "POST /api/links/lookups": () => {
        saved = [queued];
        return { body: queued };
      },
      "GET /api/links/lookups": () => ({ body: saved }),
      "GET /api/links/lookups/8": {
        body: { ...queued, state: "succeeded", result: lookupOf(1) },
      },
    });
    await userEvent.click(await screen.findByRole("radio", { name: "Bilibili" }));
    const input = screen.getByRole("combobox", { name: "Search" });
    await userEvent.type(input, "BV1Xx41117Tz{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Continue in background" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Add from Bilibili" })).not.toBeInTheDocument();
      expect(input).toHaveFocus();
    });
    expect(location.hash).toBe("#/library");
    const downloads = await screen.findByRole("link", { name: "Downloads, 1 open video lookup" });

    saved = [{ ...queued, state: "succeeded" }];
    act(() => {
      stream().send("job", { id: 8, kind: "lookup_video", state: "succeeded" });
    });
    expect(screen.queryByRole("dialog", { name: "Add from Bilibili" })).not.toBeInTheDocument();
    expect(calls).not.toContain("GET /api/links/lookups/8");
    await userEvent.click(downloads);
    const heading = await screen.findByRole("heading", { name: "Awaiting your choice" });
    expect(heading).toHaveFocus();
    expect(location.hash).toBe("#/downloads?section=lookups");
    await userEvent.click(downloads);
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });

    await userEvent.click(await screen.findByRole("button", { name: "Review" }));

    expect(await screen.findByRole("checkbox", { name: "Edit titles and artists" })).toBeVisible();
    expect(calls.filter((call) => call.startsWith("POST /api/links/"))).toEqual([
      "POST /api/links/lookups",
    ]);
  });

  it.each([
    { role: "member", title: "Night Drive", id: 504, other: "Mixtape" },
    { role: "admin", title: "Mixtape", id: 505, other: "Night Drive" },
  ] as const)(
    "lets a $role cancel an eligible download without removing its song",
    async ({ role, title, id, other }) => {
      let finish: () => void = () => undefined;
      const after = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { calls } = open("#/downloads", {
        ...downloading(),
        "GET /api/me": { body: { ...ALICE, role } },
        [`POST /api/jobs/${String(id)}/cancel`]: {
          body: { id, state: "cancelled", failure_message: "" },
          after,
        },
      });
      const user = userEvent.setup();
      const active = within(await screen.findByRole("tabpanel", { name: "Downloading" }));

      await user.click(
        await active.findByRole("button", { name: `Download actions for ${title}` }),
      );
      await user.click(screen.getByRole("menuitem", { name: "Cancel download" }));

      const cancel = screen.getByRole("menuitem", { name: "Cancel download" });
      expect(cancel).toHaveAttribute("aria-busy", "true");
      expect(cancel).toHaveAttribute("aria-disabled", "true");
      expect(active.getByRole("progressbar", { name: title })).toBeVisible();
      finish();
      await waitFor(() => {
        expect(active.queryByRole("progressbar", { name: title })).not.toBeInTheDocument();
      });
      expect(active.getByRole("progressbar", { name: other })).toBeVisible();
      expect(calls.filter((call) => call.startsWith("POST /api/jobs/"))).toEqual([
        `POST /api/jobs/${String(id)}/cancel`,
      ]);
      await user.click(screen.getByRole("link", { name: "Library" }));
      expect(await screen.findByRole("button", { name: title })).toBeVisible();
    },
  );

  it("shows progress without an action menu for another Account's active Job", async () => {
    open("#/downloads", {
      ...downloading(),
      "GET /api/me": { body: { ...ALICE, id: 3, role: "member" } },
    });
    const active = within(await screen.findByRole("tabpanel", { name: "Downloading" }));

    expect(await active.findByRole("progressbar", { name: "Night Drive" })).toBeVisible();
    expect(active.queryByRole("button")).not.toBeInTheDocument();
    expect(active.queryByRole("link")).not.toBeInTheDocument();
  });

  it("shows a cancellation refusal without hiding the active download", async () => {
    open("#/downloads", {
      ...downloading(),
      "POST /api/jobs/504/cancel": { status: 503, body: { detail: "Try again shortly." } },
    });
    const active = within(await screen.findByRole("tabpanel", { name: "Downloading" }));
    const user = userEvent.setup();

    await user.click(
      await active.findByRole("button", { name: "Download actions for Night Drive" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Cancel download" }));

    expect(await within(screen.getByRole("menu")).findByRole("alert")).toHaveTextContent(
      "Try again shortly.",
    );
    expect(screen.getByRole("menuitem", { name: "Cancel download" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(active.getByRole("progressbar", { name: "Night Drive" })).toBeVisible();
  });

  it("translates download progress and the retry explanation without translating provider detail", async () => {
    open("#/downloads", downloading());
    render(<LanguageSelect />);
    const user = userEvent.setup();
    await screen.findByRole("progressbar", { name: "Night Drive" });

    try {
      await user.selectOptions(screen.getByRole("combobox", { name: "Language" }), "zh-Hans");

      const downloads = within(screen.getByRole("tabpanel", { name: "正在下载" }));
      expect(downloads.getByRole("progressbar", { name: "Mixtape" })).toHaveAttribute(
        "aria-valuetext",
        "medleyplay 恢复在线后开始下载",
      );
      expect(downloads.getByRole("progressbar", { name: "Slow Train" })).toHaveAttribute(
        "aria-valuetext",
        expect.stringMatching(/^最早于 .+ 重试。Bilibili refused the request \(403\)\.$/u),
      );
    } finally {
      const language = screen.queryByRole("combobox", { name: "语言" });
      if (language !== null) await user.selectOptions(language, "auto");
    }
  });

  it("shows active downloads with measured progress and keeps saved tracks in Downloaded", async () => {
    open("#/downloads", downloading());

    const under = await screen.findByRole("tabpanel", { name: "Downloading" });

    const rows = await within(under).findAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Night DriveBlue Room42%",
      "MixtapeBlue RoomWaiting for Online",
      "Long RoadBlue RoomPreparing download",
      expect.stringMatching(/^Slow TrainBlue RoomRetry no earlier than /u),
    ]);
    expect(within(under).getByRole("progressbar", { name: "Night Drive" })).toHaveAttribute(
      "value",
      "0.42",
    );
    expect(within(under).getByRole("progressbar", { name: "Mixtape" })).toHaveAttribute(
      "value",
      "0",
    );
    expect(within(under).getByRole("progressbar", { name: "Long Road" })).not.toHaveAttribute(
      "value",
    );
    expect(within(under).getByRole("progressbar", { name: "Slow Train" })).toHaveAttribute(
      "value",
      "0",
    );
    expect(within(under).getByText(/^Retry no earlier than /u)).toHaveAttribute(
      "title",
      expect.stringContaining("Bilibili refused the request (403)."),
    );
    expect(within(under).queryByRole("button", { name: "Shiver" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Downloaded" }));
    const saved = within(await screen.findByRole("tabpanel", { name: "Downloaded" }));
    expect(saved.getByRole("button", { name: "Shiver" })).toBeVisible();
  });

  it("keeps unresolved failures in Action needed instead of Downloaded", async () => {
    open("#/downloaded", {
      ...downloading(),
      ...signedIn([
        ...LIBRARY,
        trackOf(8, "Lost Signal", { download_failed: true, download_failure_job_id: 17 }),
      ]),
    });

    const saved = within(await screen.findByRole("tabpanel", { name: "Downloaded" }));
    expect(saved.getByRole("button", { name: "Shiver" })).toBeVisible();
    expect(saved.queryByRole("button", { name: "Lost Signal" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Action needed" }));
    const attention = within(await screen.findByRole("tabpanel", { name: "Action needed" }));
    expect(attention.getByText("Lost Signal")).toBeVisible();
    expect(attention.queryByRole("button", { name: "Shiver" })).not.toBeInTheDocument();
  });

  it("hides a dismissed failed download from Action needed and the Library", async () => {
    const lost = trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: 17 });
    const sent: unknown[] = [];
    open("#/downloads?section=attention", {
      ...signedIn([...LIBRARY, lost]),
      "GET /api/tracks": () => ({
        body: [
          ...LIBRARY,
          {
            ...lost,
            download_failure_job_id: sent.length === 0 ? 17 : null,
            download_dismissed: sent.length > 0,
          },
        ],
      }),
      "GET /api/tracks/7/download": {
        body: { ...downloadOf(7, "failed", "The download failed."), job_id: 17 },
      },
      "POST /api/downloads/failed/dismiss": (request) => {
        sent.push(request);
        return { status: 204 };
      },
    });

    await userEvent.click(await screen.findByRole("button", { name: /^Download failed/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Dismiss failed download" }));

    await waitFor(() => {
      expect(screen.queryByText("Lost Signal")).not.toBeInTheDocument();
    });
    expect(sent).toEqual([{ job_ids: [17] }]);
    await userEvent.click(screen.getByRole("link", { name: "Library" }));
    expect(await screen.findByRole("heading", { name: "Library" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lost Signal" })).not.toBeInTheDocument();
  });

  it("reports a failed dismissal instead of an earlier download status error", async () => {
    const lost = trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: 17 });
    open("#/downloads?section=attention", {
      ...signedIn([...LIBRARY, lost]),
      "GET /api/tracks/7/download": { status: 503, body: { detail: "Could not read status." } },
      "POST /api/downloads/failed/dismiss": { status: 503, body: { detail: "Could not dismiss." } },
    });
    await userEvent.click(await screen.findByRole("button", { name: /^Download failed/u }));
    const menu = within(screen.getByRole("menu"));
    expect(await menu.findByRole("alert")).toHaveTextContent("Could not read status.");

    await userEvent.click(menu.getByRole("menuitem", { name: "Dismiss failed download" }));

    await waitFor(() => {
      expect(menu.getByRole("alert")).toHaveTextContent("Could not dismiss.");
    });
    expect(menu.getByRole("menuitem", { name: "Retry download" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("dismisses all failed downloads without removing a saved file", async () => {
    const failures = [
      trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: 17 }),
      trackOf(8, "Night Drive", { download_failed: true, download_failure_job_id: 19 }),
    ];
    const sent: unknown[] = [];
    open("#/downloads?section=attention", {
      ...signedIn([...LIBRARY, ...failures]),
      "GET /api/tracks": () => ({
        body: [
          ...LIBRARY,
          ...(sent.length === 0
            ? failures
            : failures.map((track) => ({ ...track, download_failure_job_id: null }))),
        ],
      }),
      "POST /api/downloads/failed/dismiss": (request) => {
        sent.push(request);
        return { status: 204 };
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss all failed downloads" }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Lost Signal")).not.toBeInTheDocument();
    });
    expect(sent).toEqual([{ job_ids: [17, 19] }]);
    expect(screen.queryByRole("button", { name: "Dismiss all failed downloads" })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "Downloaded" }));
    expect(await screen.findByRole("button", { name: "Shiver" })).toBeVisible();
  });

  it("preserves a pending bulk dismissal and its refusal across tab switches", async () => {
    const lost = trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: 17 });
    let finish: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finish = resolve;
    });
    open("#/downloads?section=attention", {
      ...signedIn([lost]),
      "POST /api/downloads/failed/dismiss": { status: 503, body: { detail: "Try again." }, after },
    });
    const dismiss = () => screen.getByRole("button", { name: "Dismiss all failed downloads" });

    await userEvent.click(
      await screen.findByRole("button", { name: "Dismiss all failed downloads" }),
    );
    await userEvent.click(screen.getByRole("tab", { name: "Downloading" }));
    await screen.findByRole("tabpanel", { name: "Downloading" });
    await userEvent.click(screen.getByRole("tab", { name: "Action needed" }));
    const attention = within(await screen.findByRole("tabpanel", { name: "Action needed" }));

    expect(dismiss()).toBeDisabled();
    await act(async () => {
      finish();
      await after;
    });
    expect(await attention.findByRole("alert")).toHaveTextContent("Try again.");
    expect(dismiss()).toBeEnabled();
  });

  it("closes a failed row menu on tab change without losing its pending dismissal", async () => {
    const lost = trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: 17 });
    let finish: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finish = resolve;
    });
    open("#/downloads?section=attention", {
      ...signedIn([lost]),
      "GET /api/tracks/7/download": { body: { ...downloadOf(7, "failed", "Failed."), job_id: 17 } },
      "POST /api/downloads/failed/dismiss": { status: 503, body: { detail: "Try again." }, after },
    });
    const openMenu = async () => {
      await userEvent.click(
        await screen.findByRole("button", { name: /^Download failed.*Lost Signal/u }),
      );
      return within(screen.getByRole("menu"));
    };
    const menu = await openMenu();
    await userEvent.click(menu.getByRole("menuitem", { name: "Dismiss failed download" }));

    await userEvent.click(screen.getByRole("tab", { name: "Downloading" }));
    await screen.findByRole("tabpanel", { name: "Downloading" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Action needed" }));
    const returned = await openMenu();
    expect(returned.getByRole("menuitem", { name: "Dismissing…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    await act(async () => {
      finish();
      await after;
    });
    expect(await returned.findByRole("alert")).toHaveTextContent("Try again.");
  });

  it("does not carry a pending dismissal or refusal over to a replacement failed job", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    let job = 17;
    const track = () =>
      trackOf(7, "Lost Signal", { download_failed: true, download_failure_job_id: job });
    let finish: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { calls } = open("#/downloads?section=attention", {
      ...signedIn([track()]),
      "GET /api/tracks": () => ({ body: [track()] }),
      "GET /api/tracks/7/download": () => ({
        body: { ...downloadOf(7, "failed", `Attempt ${String(job)} failed.`), job_id: job },
      }),
      "POST /api/downloads/failed/dismiss": {
        status: 503,
        body: { detail: "Old refusal." },
        after,
      },
    });
    const warning = () => screen.findByRole("button", { name: /^Download failed.*Lost Signal/u });
    await userEvent.click(await warning());
    await userEvent.click(screen.getByRole("menuitem", { name: "Dismiss failed download" }));

    await userEvent.click(screen.getByRole("tab", { name: "Downloading" }));
    await screen.findByRole("tabpanel", { name: "Downloading" });
    job = 18;
    const priorReads = calls.filter((call) => call === "GET /api/tracks").length;
    act(() => {
      stream().send("tracks");
    });
    await waitFor(() => {
      expect(calls.filter((call) => call === "GET /api/tracks").length).toBeGreaterThan(priorReads);
    });
    await userEvent.click(screen.getByRole("tab", { name: "Action needed" }));
    await userEvent.click(await warning());

    const replacement = within(screen.getByRole("menu"));
    expect(await replacement.findByText("Attempt 18 failed.")).toBeVisible();
    expect(
      replacement.getByRole("menuitem", { name: "Dismiss failed download" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await act(async () => {
      finish();
      await after;
    });
    expect(replacement.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("uses a split album's file for recovery and dismisses its failure once for all songs", async () => {
    const failed = { download_failed: true, download_failure_job_id: 17 } as const;
    const file = trackOf(7, "Sessions", {
      ...failed,
      split: true,
      kind: "album",
      site: "bilibili",
    });
    const first = trackOf(8, "First song", { ...failed, segment_of: 7 });
    const last = trackOf(9, "Last song", { ...failed, segment_of: 7 });
    const other = trackOf(10, "Other take", { ...failed, download_failure_job_id: 19 });
    const sent: unknown[] = [];
    const { calls } = open("#/downloads?section=attention", {
      ...signedIn([file, first, last, other]),
      "GET /api/tracks": () => ({
        body: [
          ...[file, first, last].map((track) =>
            sent.length === 0 ? track : { ...track, download_failure_job_id: null },
          ),
          other,
        ],
      }),
      "GET /api/tracks/7/download": {
        body: { ...downloadOf(7, "failed", "The download failed."), job_id: 17 },
      },
      "POST /api/downloads/failed/dismiss": (body) => {
        sent.push(body);
        return { status: 204 };
      },
    });
    const attention = within(await screen.findByRole("tabpanel", { name: "Action needed" }));
    expect(attention.queryByText("Filter", { selector: "summary" })).not.toBeInTheDocument();
    const filter = screen.getByRole("searchbox", { name: "Filter activity" });
    await userEvent.type(filter, "First");
    await userEvent.click(screen.getByRole("button", { name: /^Download failed.*First song/u }));
    const retry = await screen.findByRole("menuitem", { name: "Retry download" });
    await waitFor(() => {
      expect(retry).not.toHaveAttribute("aria-disabled", "true");
    });
    expect(calls).toContain("GET /api/tracks/7/download");
    expect(calls).not.toContain("GET /api/tracks/8/download");
    await userEvent.keyboard("{Escape}");

    await userEvent.click(
      screen.getByRole("button", { name: "Dismiss matching failed downloads" }),
    );

    expect(sent).toEqual([{ job_ids: [17] }]);
    await userEvent.clear(filter);
    await waitFor(() => {
      expect(attention.getByText("Other take")).toBeVisible();
      expect(attention.queryByText("First song")).not.toBeInTheDocument();
      expect(attention.queryByText("Last song")).not.toBeInTheDocument();
    });
  });

  it("moves a retried split album to Downloading without leaving its songs in Action needed", async () => {
    const failed = { download_failed: true, download_failure_job_id: 17 };
    const file = trackOf(7, "Sessions", {
      ...failed,
      split: true,
      kind: "album",
      site: "bilibili",
    });
    const first = trackOf(8, "First song", { ...failed, segment_of: 7 });
    const last = trackOf(9, "Last song", { ...failed, segment_of: 7 });
    let retried = false;
    open("#/downloads?section=attention", {
      ...signedIn([file, first, last]),
      "GET /api/downloads": () => ({
        body: retried ? [downloadUnderWayOf(7, { id: 18, requested_by: ALICE.id })] : [],
      }),
      "GET /api/tracks/7/download": {
        body: { ...downloadOf(7, "failed", "The download failed."), job_id: 17 },
      },
      "POST /api/jobs/17/retry": () => {
        retried = true;
        return { body: { id: 18, state: "queued", failure_message: "" } };
      },
    });
    const attention = within(await screen.findByRole("tabpanel", { name: "Action needed" }));
    expect(attention.getByText("First song")).toBeVisible();
    expect(attention.getByText("Last song")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /^Download failed.*First song/u }));
    const retry = await screen.findByRole("menuitem", { name: "Retry download" });
    await waitFor(() => {
      expect(retry).not.toHaveAttribute("aria-disabled", "true");
    });

    await userEvent.click(retry);

    expect(await screen.findByText("No downloads need attention.")).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Downloading" }));
    expect(await screen.findByRole("progressbar", { name: "Sessions" })).toBeVisible();
  });

  it("keeps a stable Downloading destination while nothing downloads", async () => {
    open("#/downloads");

    const active = within(await screen.findByRole("tabpanel", { name: "Downloading" }));
    expect(active.getByText("No downloads are active.")).toBeVisible();
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "Downloading", selected: true })).toHaveFocus();
    });
  });
});

describe("cleaning up", () => {
  it("renames a name only a split file writes on that file, which its songs follow", async () => {
    const sent: unknown[] = [];
    open("#/clean-up", {
      ...signedIn([
        trackOf(14, "郊游", { artist: "蛙池乐队", album_artist: "蛙池乐队", split: true }),
        trackOf(588, "郊游", { artist: "蛙池", album_artist: "蛙池", segment_of: 14 }),
      ]),
      "GET /api/artist-names": {
        body: {
          names: [
            { ...artistNameOf("蛙池乐队"), looked_at: "2026-11-15T12:00:00Z" },
            artistNameOf("蛙池"),
          ],
          artists: [],
        },
      },
      "POST /api/tracks/details": (body) => {
        sent.push(body);
        return { body: { changed: 1 } };
      },
    });

    await userEvent.click(
      await screen.findByRole("button", { name: "Show the songs of 蛙池乐队 by 蛙池" }),
    );

    expect(sent).toEqual([
      { track_ids: [14], values: { artist: "蛙池" } },
      { track_ids: [14], values: { album_artist: "蛙池" } },
    ]);
  });
});
