/** @file The album header opens one Auto-Match batch at desktop and phone widths. */

import { expect, test } from "@playwright/test";

import type { Account, LyricsMatch, Mode, Track } from "../src/api";

const ALBUM = "Test album";
const ARTIST = "Test artist";
const TITLES = [
  "First light",
  "Last train",
  ...Array.from({ length: 22 }, (_, index) => `Song ${String(index + 3)}`),
];

for (const width of [390, 1280]) {
  test(`album Auto-Match opens, reviews and saves at ${String(width)}px`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const me = (await (await request.get("/api/me")).json()) as Account;
    const mode = (await (await request.get("/api/mode")).json()) as Mode;
    const response = await request.get("/api/tracks");
    const [file] = (await response.json()) as Track[];
    if (file === undefined) throw new Error("No synthetic tracks in the Library");
    const tracks = TITLES.map((title, index): Track => ({
      ...file,
      id: 7000 + index,
      title,
      album: ALBUM,
      album_artist: ARTIST,
      artist: ARTIST,
      artists: [ARTIST],
      kind: "song",
      kind_reason: "named",
      split: false,
      segment_of: null,
      cover: null,
      has_lyrics: false,
    }));
    let starts = 0;
    let saves = 0;
    let statuses: readonly LyricsMatch[] = [];
    await page.route("**/api/tracks", (route) => route.fulfill({ json: tracks }));
    await page.route("**/api/mode", (route) => route.fulfill({ json: { ...mode, online: true } }));
    await page.route("**/api/events?*", (route) =>
      route.fulfill({ contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" }),
    );
    await page.route("**/api/me/preferences", (route) =>
      route.fulfill({ json: { lyrics_match_confirmation: "direct", revision: 1 } }),
    );
    await page.route("**/api/features", (route) =>
      route.fulfill({ json: { multiple_accounts: false, providers: {}, ai_set_up: true } }),
    );
    await page.route("**/api/albums/lyrics-match/picks/24?*", (route) =>
      route.fulfill({
        json: { provider: "lrclib", title: "First light", artist: ARTIST, text: "A new day" },
      }),
    );
    await page.route("**/api/albums/lyrics-match?*", async (route) => {
      switch (route.request().method()) {
        case "POST":
          starts += 1;
          expect(route.request().postDataJSON()).toEqual({
            account_id: me.id,
            songs: tracks.map(({ id }) => id),
            confirmed: false,
          });
          statuses = [
            { track_id: 7000, job_id: 23, choice_job_id: 24, state: "ready", note: "" },
            { track_id: 7001, job_id: 25, state: "skipped", note: "No candidates found." },
          ];
          await route.fulfill({ status: 202, json: statuses });
          break;
        case "PUT":
          saves += 1;
          expect(route.request().postDataJSON()).toEqual({ picks: [24] });
          statuses = statuses.map((each) =>
            each.track_id === 7000 ? { ...each, state: "saved", choice_job_id: null } : each,
          );
          await route.fulfill({ json: [7000] });
          break;
        default:
          await route.fulfill({ json: statuses });
      }
    });
    await page.goto(`/#/album?${new URLSearchParams({ artist: ARTIST, name: ALBUM }).toString()}`);
    const header = page.locator(".album-heading");
    const action = header.getByRole("button", { name: "Auto-Match lyrics" });
    const pencil = header.getByRole("button", { name: "Edit details" });
    await expect(header.getByRole("button", { name: "Play all", exact: true })).toBeVisible();
    await expect(header.getByRole("button", { name: "Shuffle all", exact: true })).toBeVisible();
    const pencilBox = await pencil.boundingBox();
    const actionBox = await action.boundingBox();
    expect(actionBox?.y).toBeCloseTo(pencilBox?.y ?? 0, -1);
    expect((actionBox?.x ?? width) + (actionBox?.width ?? 0)).toBeLessThanOrEqual(width);

    await action.click();
    const dialog = page.getByRole("dialog", { name: "Match lyrics" });
    const save = dialog.getByRole("button", { name: "Save ready lyrics" });
    await expect(save).toBeInViewport({ ratio: 1 });
    const card = dialog.locator(".songs-card");
    await expect(card).toBeVisible();
    await expect(card).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(dialog.getByRole("list").getByRole("listitem")).toHaveCount(TITLES.length);
    const last = dialog.getByText("Song 24", { exact: true });
    await expect(last).not.toBeInViewport();
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("button", { name: "Add a song" })).toHaveCount(0);

    await dialog.getByRole("button", { name: "Lyrics for First light" }).click();
    await expect(page.getByText("A new day")).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "Review pick" }).locator(".songs-card"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Match lyrics", exact: true }).click();
    await save.click();
    await expect(save).toBeHidden();
    expect({ starts, saves }).toEqual({ starts: 1, saves: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(action).toBeFocused();
  });
}
