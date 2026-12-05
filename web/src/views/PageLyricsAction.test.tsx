import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type LyricsMatch } from "../api";
import { serve, trackOf } from "../testing/server";
import { AlbumLyricsAction, ArtistLyricsAction } from "./PageLyricsAction";

const MATCH = "/api/albums/lyrics-match?album=Re%3AStart&artist=ryo";
const PICK = "/api/albums/lyrics-match/picks/24?album=Re%3AStart&artist=ryo";
const SONGS = [trackOf(1, "Melt"), trackOf(2, "Encore")];
const READY: readonly LyricsMatch[] = [
  { track_id: 1, job_id: 23, state: "ready", choice_job_id: 24, note: "" },
  { track_id: 2, job_id: 25, state: "skipped", note: "No candidates found." },
];

const action = (version = "1", songs = SONGS, online = true) => (
  <AlbumLyricsAction
    album="Re:Start"
    artist="ryo"
    accountId={1}
    songs={songs}
    online={online}
    version={version}
    lyricsOf={() => null}
  />
);

function open() {
  return userEvent.click(screen.getByRole("button", { name: "Auto-Match lyrics" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Auto-Match from the album page", () => {
  it("uses the opening click to start once and refreshes the picks without starting again", async () => {
    let started = false;
    const { calls } = serve({
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: "direct" } },
      [`GET ${MATCH}`]: () => ({ body: started ? READY : [] }),
      [`POST ${MATCH}`]: (body) => {
        expect(body).toEqual({ account_id: 1, songs: [1, 2], confirmed: false });
        started = true;
        return { body: READY, status: 202 };
      },
    });

    const { rerender } = render(action());

    await open();
    const dialog = await screen.findByRole("dialog", { name: "Match lyrics" });
    await within(dialog).findByRole("button", { name: "Save ready lyrics" });
    rerender(action("2"));

    await waitFor(() => {
      expect(calls.filter((call) => call === `GET ${MATCH}`).length).toBeGreaterThan(1);
    });
    expect(calls.filter((call) => call === `POST ${MATCH}`)).toHaveLength(1);
  });

  it("asks by default, reviews the exact pending pick without finding, and saves only that pick", async () => {
    const saved = vi.fn(() => ({ body: [1] }));
    const { calls } = serve({
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: null } },
      [`GET ${MATCH}`]: { body: READY },
      [`POST ${MATCH}`]: { body: READY, status: 202 },
      [`GET ${PICK}`]: {
        body: { provider: "lrclib", title: "Melt", artist: "ryo", text: "Blue sky" },
      },
      [`PUT ${MATCH}`]: saved,
    });
    render(action());

    await open();
    const confirm = await screen.findByRole("button", { name: "Start matching" });
    expect(calls).not.toContain(`POST ${MATCH}`);
    expect(confirm).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Lyrics for Melt" }));
    expect(await screen.findByText("Blue sky")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Match lyrics" }));
    await userEvent.click(screen.getByRole("button", { name: "Save ready lyrics" }));

    expect(saved).toHaveBeenCalledWith({ picks: [24] });
    expect(calls.filter((call) => call.startsWith("POST "))).toEqual([]);
  });

  it("starts only after the listener confirms when the preference is unavailable", async () => {
    const start = vi.fn(() => ({ body: [], status: 202 }));
    serve({
      "GET /api/me/preferences": { status: 503 },
      [`GET ${MATCH}`]: { body: [] },
      [`POST ${MATCH}`]: start,
    });
    render(action());

    await open();
    const confirm = await screen.findByRole("button", { name: "Start matching" });
    expect(start).not.toHaveBeenCalled();
    await userEvent.click(confirm);

    expect(start).toHaveBeenCalledExactlyOnceWith({
      account_id: 1,
      songs: [1, 2],
      confirmed: true,
    });
  });

  it.each(["close", "navigate away"])(
    "cancels a direct start if you %s before it submits",
    async (leave) => {
      let reply: () => void = () => undefined;
      const after = new Promise<void>((resolve) => {
        reply = resolve;
      });
      const { calls } = serve({
        "GET /api/me/preferences": {
          body: { lyrics_match_confirmation: "direct" },
          after,
        },
        [`GET ${MATCH}`]: { body: [] },
      });
      const { unmount } = render(action());

      await open();
      if (leave === "close") await userEvent.click(screen.getByRole("button", { name: "Close" }));
      else unmount();
      await act(async () => {
        reply();
        await after;
      });

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(calls).not.toContain(`POST ${MATCH}`);
    },
  );

  it("does not submit if the album roster changes before direct matching", async () => {
    let reply: () => void = () => undefined;
    const after = new Promise<void>((resolve) => {
      reply = resolve;
    });
    const { calls } = serve({
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: "direct" }, after },
      [`GET ${MATCH}`]: { body: [] },
    });
    const { rerender } = render(action());

    await open();
    rerender(action("2", [...SONGS, trackOf(3, "Added since opening")]));
    await act(async () => {
      reply();
      await after;
    });

    expect(screen.getByText(/The album's songs changed/u)).toBeVisible();
    expect(calls).not.toContain(`POST ${MATCH}`);
  });

  it("shows ready picks Offline without starting a search", async () => {
    const { calls } = serve({
      "GET /api/me/preferences": { body: { lyrics_match_confirmation: "direct" } },
      [`GET ${MATCH}`]: { body: READY },
    });
    render(action("1", SONGS, false));

    await open();

    expect(await screen.findByText("Go Online to auto-match lyrics.")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Save ready lyrics" })).toBeEnabled();
    expect(calls).not.toContain(`POST ${MATCH}`);
  });
});

it("invalidates artist confirmation when the server roster changes while the dialog is open", async () => {
  const url = "/api/artists/ryo-library-id/lyrics-match";
  let roster = [{ id: 1, title: "Melt" }];
  const { calls } = serve({
    [`GET ${url}`]: () => ({ body: { songs: roster, matches: [] } }),
  });
  const artist = (version: string) => (
    <ArtistLyricsAction
      artistId="ryo-library-id"
      name="ryo"
      accountId={1}
      songs={SONGS}
      online
      version={version}
    />
  );
  const { rerender } = render(artist("1"));
  await open();
  const confirm = await screen.findByRole("button", { name: "Start matching" });
  expect(confirm).toBeEnabled();

  roster = [...roster, { id: 2, title: "Encore" }];
  rerender(artist("2"));

  expect(await screen.findByText(/The artist's songs changed/u)).toBeVisible();
  expect(confirm).toBeDisabled();
  expect(calls).not.toContain(`POST ${url}`);
});

it("only reviews an artist-scoped choice and leaves song editing outside the artist dialog", async () => {
  const url = "/api/artists/ryo-library-id/lyrics-match";
  const { calls } = serve({
    [`GET ${url}`]: {
      body: {
        songs: SONGS,
        matches: [
          READY[0],
          {
            track_id: 2,
            job_id: 25,
            state: "skipped",
            note: "Review this lyric pick where Auto-Match started.",
          },
        ],
      },
    },
    [`GET ${url}/picks/24`]: {
      body: { provider: "lrclib", title: "Melt", artist: "ryo", text: "Blue sky" },
    },
  });
  render(
    <ArtistLyricsAction
      artistId="ryo-library-id"
      name="ryo"
      accountId={1}
      songs={SONGS}
      online
      version="1"
    />,
  );

  await open();
  await userEvent.click(await screen.findByRole("button", { name: "Lyrics for Melt" }));
  const review = within(await screen.findByRole("dialog", { name: "Review pick" }));
  expect(await review.findByText("Blue sky")).toBeVisible();
  expect(review.queryByRole("button", { name: "Edit lyrics" })).toBeNull();
  await userEvent.click(review.getByRole("button", { name: "Match lyrics" }));

  expect(screen.queryByRole("button", { name: "Lyrics for Encore" })).toBeNull();
  expect(screen.getByText("Review this lyric pick where Auto-Match started.")).toBeVisible();
  expect(calls).toContain(`GET ${url}/picks/24`);
});
