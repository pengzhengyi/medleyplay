import * as sortable from "@dnd-kit/sortable";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "../App";
import { EMPTY } from "../player/queue";
import { playerOf, sleepTimerOf } from "../testing/player";
import { serve, signedIn, trackOf } from "../testing/server";
import * as covers from "./Cover";
import { LanguageSelect } from "./LanguageSelect";
import { LyricsAvailability } from "./lyricsAvailability";
import { QueuePanel } from "./QueuePanel";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the compact sleep timer usable when playback reaches the last song", async () => {
  const player = playerOf();
  const sleep = sleepTimerOf();
  const tracks = new Map([[2, trackOf(2, "Long Road")]]);
  const { rerender } = render(
    <QueuePanel player={player} tracks={tracks} sleep={sleep} minimized />,
  );
  const user = userEvent.setup();

  await user.click(screen.getByRole("button", { name: "Sleep timer" }));
  const choice = await screen.findByRole("menuitem", { name: "15 minutes" });
  choice.focus();
  rerender(
    <QueuePanel
      player={{ ...player, queue: { ...player.queue, position: 1 } }}
      tracks={tracks}
      sleep={sleep}
      minimized
    />,
  );

  expect(screen.getByText("Nothing queued.")).toBeVisible();
  expect(choice).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(sleep.start).toHaveBeenCalledExactlyOnceWith(15);
});

describe("queue updates during playback", () => {
  it("keeps small opted-in queues complete without a windowing toggle", () => {
    const player = playerOf();
    const tracks = new Map([[2, trackOf(2, "Long Road")]]);

    render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} windowed />);

    expect(upNext()).toEqual(["Long Road"]);
    expect(screen.queryByRole("button", { name: /^Display:/u })).not.toBeInTheDocument();
  });

  it("renders the initial range of a large queue before scroll geometry is observed", () => {
    const entries = Array.from({ length: 100 }, (_, index) => ({
      key: `entry:${String(index)}`,
      trackId: index,
    }));
    const player = playerOf({ queue: { ...EMPTY, entries } });
    const tracks = new Map(
      entries.map((entry) => [
        entry.trackId,
        trackOf(entry.trackId, `Song ${String(entry.trackId)}`),
      ]),
    );

    render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} windowed />);

    expect(screen.getByRole("button", { name: "Play Song 1 now" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Display: Partial" })).toHaveAccessibleDescription(
      /browser Find and screen readers/,
    );
    expect(upNext().length).toBeLessThan(40);
  });

  it("keeps a surviving row menu open when playback crosses the small-queue threshold", async () => {
    const entries = Array.from({ length: 52 }, (_, index) => ({
      key: `entry:${String(index)}`,
      trackId: index,
    }));
    const player = playerOf({ queue: { ...EMPTY, entries } });
    const tracks = new Map(
      entries.map((entry) => [
        entry.trackId,
        trackOf(entry.trackId, `Song ${String(entry.trackId)}`),
      ]),
    );
    const sleep = sleepTimerOf();
    const { rerender } = render(
      <QueuePanel player={player} tracks={tracks} sleep={sleep} windowed />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Up next actions for Song 2" }));

    rerender(
      <QueuePanel
        player={{ ...player, queue: { ...player.queue, position: 1 } }}
        tracks={tracks}
        sleep={sleep}
        windowed
      />,
    );

    expect(screen.getByRole("menu")).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Move up" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(upNext()).toHaveLength(50);
  });

  it("opens row actions without revisiting queued Track data", async () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
    ]);
    const lookup = vi.spyOn(tracks, "get");
    try {
      render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} />);
      lookup.mockClear();

      await userEvent.click(screen.getByRole("button", { name: "Up next actions for Long Road" }));

      expect(screen.getByRole("menu")).toBeVisible();
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
    }
  });

  it("does not recompute unchanged drag controls when a menu opens", async () => {
    const useSortable = vi.spyOn(sortable, "useSortable");
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
    ]);
    try {
      render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} />);
      useSortable.mockClear();

      await userEvent.click(screen.getByRole("button", { name: "Up next actions for Long Road" }));

      expect(screen.getByRole("menu")).toBeVisible();
      expect(useSortable.mock.calls.map(([options]) => options.id)).not.toContain("c");
    } finally {
      useSortable.mockRestore();
    }
  });

  it("reuses unchanged row artwork when the queue advances", async () => {
    const renderCover = vi.spyOn(covers, "Cover");
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
    ]);
    const sleep = sleepTimerOf();
    const nextPlayAt = vi.fn();
    try {
      const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
      expect(upNext()).toEqual(["Long Road", "Outro"]);
      renderCover.mockClear();

      rerender(
        <QueuePanel
          player={{ ...player, playAt: nextPlayAt, queue: { ...player.queue, position: 1 } }}
          tracks={tracks}
          sleep={sleep}
        />,
      );

      expect(upNext()).toEqual(["Outro"]);
      expect(renderCover).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "Play Outro now" }));
      expect(nextPlayAt).toHaveBeenCalledWith("c", 0);
      expect(player.playAt).not.toHaveBeenCalled();
    } finally {
      renderCover.mockRestore();
    }
  });

  it("updates an open menu's move destinations when playback advances", async () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
          { key: "d", trackId: 4 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
      [4, trackOf(4, "Encore")],
    ]);
    const sleep = sleepTimerOf();
    const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
    await userEvent.click(screen.getByRole("button", { name: "Up next actions for Outro" }));
    expect(screen.getByRole("menuitem", { name: "Move up" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );

    rerender(
      <QueuePanel
        player={{ ...player, queue: { ...player.queue, position: 1 } }}
        tracks={tracks}
        sleep={sleep}
      />,
    );

    expect(screen.getByRole("menuitem", { name: "Move up" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "Move to top" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Move down" }));
    expect(player.move).toHaveBeenCalledWith("c", 1);
  });

  it("keeps a returning row's menu closed after the open entry was removed", async () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
    ]);
    const sleep = sleepTimerOf();
    const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
    await userEvent.click(screen.getByRole("button", { name: "Up next actions for Long Road" }));

    rerender(
      <QueuePanel
        player={{
          ...player,
          queue: {
            ...player.queue,
            entries: player.queue.entries.filter(({ key }) => key !== "b"),
          },
        }}
        tracks={tracks}
        sleep={sleep}
      />,
    );
    rerender(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Up next actions for Long Road" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("switches menus and returns keyboard focus to the newest trigger", async () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 3 },
        ],
      },
    });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
    ]);
    render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} />);
    const first = screen.getByRole("button", { name: "Up next actions for Long Road" });
    const second = screen.getByRole("button", { name: "Up next actions for Outro" });
    await userEvent.click(first);

    await userEvent.click(second);

    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(second).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps duplicate Tracks bound to their own entry keys", async () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 2 },
        ],
      },
    });
    const tracks = new Map([[2, trackOf(2, "Long Road")]]);
    render(<QueuePanel player={player} tracks={tracks} sleep={sleepTimerOf()} />);
    const titles = screen.getAllByRole("button", { name: "Play Long Road now" });
    expect(titles).toHaveLength(2);
    const secondTitle = titles[1];
    if (secondTitle === undefined) throw new Error("The second queued copy is missing.");

    await userEvent.click(secondTitle);

    expect(player.playAt).toHaveBeenCalledWith("c", 0);
    const actions = screen.getAllByRole("button", { name: "Up next actions for Long Road" });
    expect(actions).toHaveLength(2);
    const firstActions = actions[0];
    if (firstActions === undefined) throw new Error("The first queued copy has no actions.");
    await userEvent.click(firstActions);
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(player.remove).toHaveBeenCalledWith("b");
  });

  it("advances Up next when the current index changes but the entries are reused", () => {
    const player = playerOf({
      queue: {
        ...EMPTY,
        entries: [
          { key: "a", trackId: 1 },
          { key: "b", trackId: 2 },
          { key: "c", trackId: 2 },
          { key: "d", trackId: 404 },
        ],
      },
    });
    const tracks = new Map([[2, trackOf(2, "Long Road")]]);
    const sleep = sleepTimerOf();
    const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
    expect(upNext()).toEqual(["Long Road", "Long Road", "A Track no longer here"]);

    rerender(
      <QueuePanel
        player={{ ...player, queue: { ...player.queue, position: 1 }, position: 0 }}
        tracks={tracks}
        sleep={sleep}
      />,
    );

    expect(upNext()).toEqual(["Long Road", "A Track no longer here"]);
    expect(screen.getByText("2 songs", { exact: true })).toBeVisible();
    expect(screen.queryByText(/ending around/u)).not.toBeInTheDocument();
  });

  it("updates names and duration totals when metadata arrives and keeps the ending time live", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    const player = playerOf({ position: 0, duration: 200 });
    const sleep = sleepTimerOf();
    const tracks = new Map([[2, trackOf(2, "Long Road", { duration_ms: null })]]);
    const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
    expect(screen.getByText("1 song", { exact: true })).toBeVisible();
    const updated = new Map([[2, trackOf(2, "New Road", { duration_ms: 120_000 })]]);

    rerender(<QueuePanel player={player} tracks={updated} sleep={sleep} />);
    const length = screen.getByText(/^1 song, 2 min, ending around/u);
    const before = length.textContent;
    const lookup = vi.spyOn(updated, "get");

    rerender(
      <QueuePanel
        player={{ ...player, position: 130, clear: vi.fn() }}
        tracks={updated}
        sleep={{ ...sleep }}
      />,
    );

    expect(upNext()).toEqual(["New Road"]);
    expect(length.textContent).not.toBe(before);
    expect(length).toHaveTextContent(/^1 song, 2 min, ending around/u);
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRestore();
    rerender(
      <QueuePanel
        player={{ ...player, status: { kind: "paused" } }}
        tracks={updated}
        sleep={sleep}
      />,
    );
    expect(length).toHaveTextContent(/^1 song, 2 min$/u);
  });

  it("uses the selected player's current commands even when the queue is unchanged", async () => {
    const local = playerOf();
    const remote = playerOf({ queue: local.queue });
    const tracks = new Map([[2, trackOf(2, "Long Road")]]);
    const sleep = sleepTimerOf();
    const { rerender } = render(<QueuePanel player={local} tracks={tracks} sleep={sleep} />);

    rerender(<QueuePanel player={remote} tracks={tracks} sleep={sleep} />);
    await userEvent.click(screen.getByRole("button", { name: "Play Long Road now" }));
    await removeFromQueue("Long Road");

    expect(remote.playAt).toHaveBeenCalledWith("b", 0);
    expect(remote.remove).toHaveBeenCalledWith("b");
    expect(local.playAt).not.toHaveBeenCalled();
    expect(local.remove).not.toHaveBeenCalled();
  });

  it("does not restore focus again when a later queue update arrives", async () => {
    const [current, first, second] = [
      { key: "a", trackId: 1 },
      { key: "b", trackId: 2 },
      { key: "c", trackId: 3 },
    ] as const;
    const player = playerOf({ queue: { ...EMPTY, entries: [current, first, second] } });
    const tracks = new Map([
      [2, trackOf(2, "Long Road")],
      [3, trackOf(3, "Outro")],
      [4, trackOf(4, "Encore")],
    ]);
    const sleep = sleepTimerOf();
    const { rerender } = render(<QueuePanel player={player} tracks={tracks} sleep={sleep} />);
    const actions = screen.getByRole("button", { name: "Up next actions for Outro" });
    await userEvent.click(actions);
    await userEvent.click(screen.getByRole("menuitem", { name: "Move to top" }));
    rerender(
      <QueuePanel
        player={{ ...player, queue: { ...player.queue, entries: [current, second, first] } }}
        tracks={tracks}
        sleep={sleep}
      />,
    );
    expect(await screen.findByText("Outro plays next.")).toBeInTheDocument();
    actions.blur();

    rerender(
      <QueuePanel
        player={{
          ...player,
          queue: { ...player.queue, entries: [current, second, first, { key: "d", trackId: 4 }] },
        }}
        tracks={tracks}
        sleep={sleep}
      />,
    );

    expect(document.body).toHaveFocus();
    expect(upNext()).toEqual(["Outro", "Long Road", "Encore"]);
  });

  it("updates lyrics and language through their contexts while the queue props stay unchanged", async () => {
    const player = playerOf();
    const tracks = new Map([[2, trackOf(2, "Long Road")]]);
    const sleep = sleepTimerOf();
    const albums = new Map<string, boolean>();
    const contents = <QueuePanel player={player} tracks={tracks} sleep={sleep} />;
    const { rerender } = render(
      <LyricsAvailability value={{ tracks, albums }}>{contents}</LyricsAvailability>,
    );
    render(<LanguageSelect />);
    expect(screen.queryByRole("img", { name: /Lyrics available/u })).not.toBeInTheDocument();
    const withLyrics = new Map([[2, trackOf(2, "Long Road", { has_lyrics: true })]]);

    rerender(
      <LyricsAvailability value={{ tracks: withLyrics, albums }}>{contents}</LyricsAvailability>,
    );
    expect(screen.getByRole("img", { name: /Lyrics available/u })).toBeVisible();
    const language = screen.getByRole("combobox", { name: "Language" });
    try {
      await userEvent.selectOptions(language, "zh-Hans");

      expect(screen.getByRole("button", { name: "立即播放「Long Road」" })).toBeVisible();
      expect(
        screen.getByRole("button", { name: "调整「Long Road」的顺序" }),
      ).toHaveAccessibleDescription(/按空格键/u);
      expect(screen.getByRole("img", { name: /有歌词/u })).toBeVisible();
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });
});

/** A signed-in page whose Tracks Intro, Long Road, and Outro are ready to play. */
async function playingIntro(next = trackOf(2, "Long Road")) {
  serve({
    ...signedIn([trackOf(1, "Intro"), next, trackOf(3, "Outro")]),
    ...Object.fromEntries(
      [1, 2, 3].map((id) => [
        `POST /api/tracks/${String(id)}/playback`,
        {
          body: {
            state: "ready",
            source_id: id,
            audio_url: `/api/sources/${String(id)}/audio`,
            media_type: "audio/wav",
          },
        },
      ]),
    ),
  });
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Intro" }));
}

function upNext(): string[] {
  const queue = screen.getByRole("region", { name: "Up next" });
  return within(queue)
    .queryAllByRole("listitem")
    .flatMap((item) => item.querySelector(".entry-title")?.textContent ?? []);
}

async function removeFromQueue(title: string) {
  await userEvent.click(screen.getByRole("button", { name: `Up next actions for ${title}` }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
}

describe("the queue", () => {
  it("translates the drag help, names and empty queue explanation without changing song names", async () => {
    await playingIntro();
    render(<LanguageSelect />);
    const user = userEvent.setup();
    const language = screen.getByRole("combobox", { name: "Language" });
    const queue = screen.getByRole("region", { name: "Up next" });

    try {
      await user.selectOptions(language, "zh-Hans");

      const chinese = within(screen.getByRole("region", { name: "接下来播放" }));
      expect(
        chinese.getByRole("button", { name: "调整「Outro」的顺序" }),
      ).toHaveAccessibleDescription(/按空格键/u);
      expect(chinese.getByRole("button", { name: "立即播放「Long Road」" })).toBeVisible();
      expect(chinese.getByText(/^2 首歌曲，6 分钟/u)).toBeVisible();
      await user.click(chinese.getByRole("button", { name: "更多队列操作" }));
      await user.click(screen.getByRole("menuitem", { name: "清空接下来播放的队列" }));
      expect(within(queue).getByText("队列为空。可从列表中添加曲目，稍后播放。")).toBeVisible();
    } finally {
      await user.selectOptions(language, "auto");
    }
  });

  it("queues the Tracks after the one chosen", async () => {
    await playingIntro();

    expect(upNext()).toEqual(["Long Road", "Outro"]);
    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("Intro"),
    ).toBeInTheDocument();
  });

  it("says how many songs are queued and how long they play", async () => {
    await playingIntro();

    const queue = screen.getByRole("region", { name: "Up next" });
    expect(within(queue).getByText(/^2 songs, 6 min/u)).toBeInTheDocument();
  });

  it("shows only the count when the queue has a song of unknown length", async () => {
    await playingIntro(trackOf(2, "Long Road", { duration_ms: null }));

    const queue = within(screen.getByRole("region", { name: "Up next" }));
    expect(queue.getByText("2 songs", { exact: true })).toBeVisible();
    expect(queue.queryByText(/ending around/u)).not.toBeInTheDocument();
  });

  it("removes what plays next", async () => {
    await playingIntro();

    await removeFromQueue("Long Road");

    expect(upNext()).toEqual(["Outro"]);
  });

  it("gives each Track a handle to drag it into another place by", async () => {
    await playingIntro();

    const handle = screen.getByRole("button", { name: "Reorder Outro" });

    expect(handle).toHaveAttribute("aria-roledescription", "sortable");
    expect(handle).toHaveAccessibleDescription(/press Space to pick the Track up/);
  });

  it("puts a Track asked for next before the rest", async () => {
    await playingIntro();

    await userEvent.click(screen.getByRole("button", { name: "Play Outro next" }));

    expect(upNext()).toEqual(["Outro", "Long Road", "Outro"]);
  });

  it("clears what plays next without removing the current track", async () => {
    await playingIntro();
    const queue = within(screen.getByRole("region", { name: /^Up next$/u }));
    const user = userEvent.setup();
    expect(queue.queryByRole("button", { name: "Clear Up next" })).not.toBeInTheDocument();

    await user.click(queue.getByRole("button", { name: "More queue actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Clear Up next" }));

    expect(
      screen.getByText("Nothing queued. Add a Track from the list to play it later."),
    ).toBeInTheDocument();
    expect(queue.queryByRole("button", { name: "More queue actions" })).not.toBeInTheDocument();
    expect(queue.getByRole("tab", { name: "Up next" })).toHaveFocus();
    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("Intro"),
    ).toBeInTheDocument();
  });

  it("moves on to the next Track", async () => {
    await playingIntro();

    await userEvent.click(
      within(screen.getByRole("region", { name: "Player" })).getByRole("button", { name: "Next" }),
    );

    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("Long Road"),
    ).toBeInTheDocument();
    expect(upNext()).toEqual(["Outro"]);
  });

  it("plays a song from Up next at once, passing the ones before it", async () => {
    await playingIntro();

    await userEvent.click(screen.getByRole("button", { name: "Play Outro now" }));

    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("Outro"),
    ).toBeInTheDocument();
    expect(upNext()).toEqual([]);
  });

  it("plays a song when its row is clicked anywhere but its own buttons", async () => {
    await playingIntro();
    const queue = screen.getByRole("region", { name: "Up next" });
    const row = within(queue).getByRole("button", { name: "Play Long Road now" }).closest("li");

    await userEvent.click(within(row ?? queue).getByText("The Band"));

    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("Long Road"),
    ).toBeInTheDocument();
    expect(upNext()).toEqual(["Outro"]);
  });
});

/**
 * A signed-in page playing Melt from the Library, so the songs of 生如夏花, a file
 * split into three songs, and Bremen, an album in one file, play next.
 */
async function playingMelt(lyrics: "none" | "partial" | "complete" = "none") {
  const tracks = [
    trackOf(1, "Melt"),
    trackOf(9, "生如夏花", {
      artist: "朴树",
      kind: "album",
      split: true,
      has_lyrics: lyrics === "complete",
    }),
    trackOf(11, "傲慢的上校", {
      artist: "朴树",
      segment_of: 9,
      track_number: 1,
      has_lyrics: lyrics !== "none",
    }),
    trackOf(12, "浮游", {
      artist: "朴树",
      segment_of: 9,
      track_number: 2,
      has_lyrics: lyrics !== "none",
    }),
    trackOf(13, "生如夏花", {
      artist: "朴树",
      segment_of: 9,
      track_number: 3,
      has_lyrics: lyrics === "complete",
    }),
    trackOf(20, "Bremen", { artist: "ハチ", kind: "album", duration_ms: 3_600_000 }),
  ];
  serve({
    ...signedIn(tracks),
    ...Object.fromEntries(
      tracks.map(({ id }) => [
        `POST /api/tracks/${String(id)}/playback`,
        {
          body: {
            state: "ready",
            source_id: id,
            audio_url: `/api/sources/${String(id)}/audio`,
            media_type: "audio/wav",
          },
        },
      ]),
    ),
  });
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Melt" }));
  return screen.getByRole("region", { name: "Up next" });
}

describe("an album in the queue", () => {
  it("keeps a song's menu closed after its album is folded and expanded", async () => {
    const queue = await playingMelt();
    await userEvent.click(within(queue).getByRole("button", { name: "Up next actions for 浮游" }));
    expect(screen.getByRole("menu")).toBeVisible();

    fireEvent.click(within(queue).getByRole("button", { name: "Hide the songs of 生如夏花" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(within(queue).getByRole("button", { name: "Show the songs of 生如夏花" }));

    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(within(queue).getByRole("button", { name: "Up next actions for 浮游" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(upNext()).toEqual(["傲慢的上校", "浮游", "生如夏花", "Bremen"]);
  });

  it("does not claim complete album lyrics when the only missing song leaves the queue", async () => {
    const queue = await playingMelt("partial");

    await removeFromQueue("生如夏花");

    const album = within(queue).getByRole("listitem", { name: "生如夏花, 1 of 3" });
    expect(within(album).getByRole("img", { name: "Album" })).toBeVisible();
    expect(
      within(queue).queryByRole("img", { name: /All songs have lyrics/ }),
    ).not.toBeInTheDocument();
    expect(within(queue).getAllByRole("img", { name: /Lyrics available/ })).toHaveLength(2);
    expect(queue.querySelectorAll(".kind-mark .lyrics-badge")).toHaveLength(2);
    expect(queue.querySelector(".cover .lyrics-badge")).toBeNull();
  });

  it("marks complete album lyrics once on the queue's record icon", async () => {
    const queue = await playingMelt("complete");

    const album = within(queue).getByRole("listitem", { name: "生如夏花, 1 of 3" });
    expect(within(album).getByRole("img", { name: "Album, All songs have lyrics" })).toBeVisible();
    expect(album.querySelectorAll(".lyrics-badge")).toHaveLength(1);
  });

  it("shows the songs of one file under its name, saying where they start", async () => {
    const queue = await playingMelt();

    const album = within(queue).getByRole("listitem", { name: "生如夏花, 1 of 3" });
    expect(within(album).getByText("1 of 3")).toBeVisible();
    expect(upNext()).toEqual(["傲慢的上校", "浮游", "生如夏花", "Bremen"]);
  });

  it("marks an album in one file as an album, and a song as a song", async () => {
    const queue = await playingMelt();

    const marks = within(queue).getAllByRole("img", { name: /^(Song|Album)/u });
    expect(marks.map((mark) => mark.title)).toEqual([
      "Album",
      "Song",
      "Song",
      "Song",
      "Album, guessed from its length",
    ]);
  });

  it("plays an album from its first song queued", async () => {
    const queue = await playingMelt();

    await userEvent.click(within(queue).getByRole("button", { name: "Play 生如夏花 from song 1" }));

    expect(
      within(screen.getByRole("region", { name: "Player" })).getByText("傲慢的上校"),
    ).toBeInTheDocument();
    expect(upNext()).toEqual(["浮游", "生如夏花", "Bremen"]);
  });

  it("removes the rest of an album at once", async () => {
    const queue = await playingMelt();

    await userEvent.click(
      within(queue).getByRole("button", { name: "Remove the rest of 生如夏花" }),
    );

    expect(upNext()).toEqual(["Bremen"]);
  });

  it("folds an album's songs away, and shows them again", async () => {
    const queue = await playingMelt();
    const toggle = within(queue).getByRole("button", { name: "Hide the songs of 生如夏花" });

    await userEvent.click(toggle);
    const folded = upNext();
    await userEvent.click(
      within(queue).getByRole("button", { name: "Show the songs of 生如夏花" }),
    );

    expect(folded).toEqual(["Bremen"]);
    expect(upNext()).toEqual(["傲慢的上校", "浮游", "生如夏花", "Bremen"]);
  });

  it("moves an entry past the songs in a folded album without starting playback", async () => {
    const queue = await playingMelt();
    const withinQueue = within(queue);
    await userEvent.click(withinQueue.getByRole("button", { name: "Hide the songs of 生如夏花" }));
    const actions = withinQueue.getByRole("button", { name: "Up next actions for Bremen" });

    actions.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(screen.getByRole("menuitem", { name: "Move to top" }));

    expect(await screen.findByText("Bremen plays next.")).toBeInTheDocument();
    expect(actions).toHaveFocus();
    expect(within(screen.getByRole("region", { name: "Player" })).getByText("Melt")).toBeVisible();
    await userEvent.click(withinQueue.getByRole("button", { name: "Show the songs of 生如夏花" }));
    expect(upNext()).toEqual(["Bremen", "傲慢的上校", "浮游", "生如夏花"]);
  });

  it("returns focus to the album when a moved song joins its folded group", async () => {
    const queue = await playingMelt();
    const actions = within(queue).getByRole("button", { name: "Up next actions for 生如夏花" });
    await userEvent.click(actions);
    await userEvent.click(screen.getByRole("menuitem", { name: "Move to end" }));
    await userEvent.click(
      within(queue).getByRole("button", { name: "Hide the songs of 生如夏花" }),
    );
    await userEvent.click(actions);
    await userEvent.click(screen.getByRole("menuitem", { name: "Move up" }));

    expect(await screen.findByText("生如夏花 plays third.")).toBeInTheDocument();
    expect(upNext()).toEqual(["Bremen"]);
    expect(within(queue).getByRole("button", { name: "Show the songs of 生如夏花" })).toHaveFocus();
  });
});
