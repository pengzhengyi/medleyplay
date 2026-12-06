import { type Page, expect, test } from "@playwright/test";

import type { Track } from "../src/api";
import { chooseListDisplay, displayTrigger } from "./list-display";

/** Wait for the server to answer a save of a Track's `what`. */
const saved = (page: Page, what: "favorite" | "rating") =>
  page.waitForResponse((response) => response.url().endsWith(`/${what}`) && response.ok());

const row = (page: Page, title: string) =>
  page.getByRole("row").filter({ has: page.getByRole("button", { name: title, exact: true }) });

test("a favorite and a rating are kept by the server", async ({ page }) => {
  await page.goto("/");
  const heart = page.getByRole("button", { name: "Favorite Bravo" }).first();
  const stars = row(page, "Bravo").getByRole("group", { name: "Rate Bravo" });

  // Each click's save reaches the server before the reload asks it again.
  await Promise.all([saved(page, "favorite"), heart.click()]);
  await Promise.all([
    saved(page, "rating"),
    stars.getByRole("button", { name: "4 stars" }).click(),
  ]);
  await expect(heart).toHaveAttribute("aria-pressed", "true");
  await page.reload();

  await expect(page.getByRole("button", { name: "Favorite Bravo" }).first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(row(page, "Bravo").getByRole("button", { name: "4 stars" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // Put Bravo back as the other tests expect it.
  await Promise.all([
    saved(page, "favorite"),
    page.getByRole("button", { name: "Favorite Bravo" }).first().click(),
  ]);
  await Promise.all([
    saved(page, "rating"),
    row(page, "Bravo").getByRole("button", { name: "4 stars" }).click(),
  ]);
  await expect(row(page, "Bravo").getByRole("button", { name: "4 stars" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

/** The answers the server caches: the songs, and what is read beside them. */
const CACHED = [
  "/api/tracks",
  "/api/artist-names",
  "/api/names-to-tidy",
  "/api/split-offers",
  "/api/artist-splits",
  "/api/shared-names",
  "/api/artist-photos/missing",
];

/** Wait for each cached answer once; return each one's status, by path. */
const cachedAnswers = (page: Page) =>
  Promise.all(
    CACHED.map(async (path) => {
      const response = await page.waitForResponse(
        (each) => new URL(each.url()).pathname === path && each.request().method() === "GET",
      );
      return [path, response.status()] as const;
    }),
  );

test("returning to the page with nothing changed reads each cached answer as unchanged", async ({
  page,
}) => {
  const first = cachedAnswers(page);
  await page.goto("/");
  await first;

  // Other tests write as this one runs: a return with no write between it and the last is
  // all unchanged.
  await expect(async () => {
    const again = cachedAnswers(page);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(await again).toEqual(CACHED.map((path) => [path, 304]));
  }).toPass({ timeout: 30_000 });
});

test("sorting by time plays from the sorted order", async ({ page }) => {
  await page.goto("/");

  await page.getByRole("button", { name: "Time", exact: true }).click();
  await expect(page.getByRole("columnheader", { name: "Time" })).toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  await page.getByRole("button", { name: "Charlie", exact: true }).click();

  const queue = page.getByRole("region", { name: "Up next" }).getByRole("listitem");
  await expect(queue).toHaveText([/Alpha/, /Bravo/, /Delta/]);
});

/** A Library of `count` songs, "Song 1" on, by 40 artists over 90 albums, as the server lists them. */
function manySongs(count: number): Track[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    title: `Song ${String(i + 1)}`,
    artist: `Artist ${String(i % 40)}`,
    artists: [`Artist ${String(i % 40)}`],
    artist_ids: [`artist-${String(i % 40)}`],
    album: `Album ${String(i % 90)}`,
    album_artist: "",
    year: null,
    genre: "",
    duration_ms: 180_000,
    added_at: "2026-10-01T12:00:00Z",
    favorite: false,
    rating: null,
    play_count: 0,
    last_played_at: null,
    availability: "ok",
    downloaded: false,
    download_failed: false,
    download_failure_job_id: null,
    track_number: null,
    disc_number: null,
    site: null,
    video: null,
    segment_of: null,
    split: false,
    kind: "song",
    kind_reason: "length",
    cover: null,
    community: null,
    album_rating: null,
    has_lyrics: false,
  }));
}

test("a large Library keeps only the rows on screen in the page", async ({ page }) => {
  const tracks = manySongs(5000);
  await page.route("**/api/tracks", (route) => route.fulfill({ json: tracks }));
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Song 1", exact: true })).toBeVisible();

  expect(await page.locator("table.tracks tbody tr:not(.spacer)").count()).toBeLessThan(100);
  await expect(page.getByRole("table")).toHaveAttribute("aria-rowcount", "5001");
  await page.mouse.wheel(0, 1_000_000);
  await expect(page.getByRole("button", { name: "Song 5000", exact: true })).toBeVisible();
  expect(await page.locator("table.tracks tbody tr:not(.spacer)").count()).toBeLessThan(100);
});

for (const all of [false, true]) {
  test(`scrolling ${all ? "full" : "windowed"} Up next past its end leaves the page where it is`, async ({
    page,
  }) => {
    await page.route("**/api/tracks", (route) => route.fulfill({ json: manySongs(200) }));
    await page.goto("/");
    await page.getByRole("button", { name: "Song 1", exact: true }).click();
    const queue = page.getByRole("region", { name: "Up next" });
    if (all) {
      await chooseListDisplay(page, displayTrigger(queue), "All");
      await expect(queue.getByRole("listitem")).toHaveCount(199);
    } else {
      await expect(queue.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "199");
      await expect.poll(() => queue.getByRole("listitem").count()).toBeLessThan(40);
      await expect(queue.getByText(/^199 songs/)).toBeVisible();
    }
    const atEnd = () =>
      queue.evaluate((panel) => panel.scrollTop + panel.clientHeight >= panel.scrollHeight - 1);

    await queue.hover();
    await page.mouse.wheel(0, 100_000);
    await expect.poll(atEnd).toBe(true);
    await page.mouse.wheel(0, 2_000);
    // A scroll over the songs moves the page by its own amount, and only once the one
    // over Up next is done with.
    await page.getByRole("button", { name: "Song 5", exact: true }).hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

    expect(await page.evaluate(() => window.scrollY)).toBeLessThan(400);
  });
}

test("a song's menu adds it to a new Playlist, and then another song to the same one", async ({
  page,
}) => {
  await page.goto("/");
  const menuOf = (title: string) =>
    row(page, title).getByRole("button", { name: `More actions for ${title}` });
  const dialog = page.getByRole("dialog");

  await row(page, "Bravo").hover();
  await menuOf("Bravo").click();
  await page.getByRole("menuitem", { name: "Add to playlist…" }).click();
  await dialog.getByRole("textbox", { name: "New playlist" }).fill("Road trip");
  await dialog.getByRole("textbox", { name: "New playlist" }).press("Enter");
  await dialog.getByRole("button", { name: "Add to 1 playlist" }).click();

  await expect(
    page.getByRole("status").filter({ hasText: "Added “Bravo” to Road trip." }),
  ).toBeVisible();
  await expect(dialog).toBeHidden();
  await row(page, "Charlie").hover();
  await menuOf("Charlie").click();
  await page.getByRole("menuitem", { name: "Add to playlist…" }).click();
  await dialog.getByRole("checkbox", { name: /Road trip/ }).check();
  await dialog.getByRole("button", { name: "Add to 1 playlist" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.goto("/#/playlists");

  await page.getByRole("link", { name: /Road trip/ }).click();
  await expect(page.getByRole("heading", { name: "Road trip" })).toBeVisible();
  await expect(
    page.getByRole("row").filter({ has: page.getByRole("button", { name: /^(Bravo|Charlie)$/ }) }),
  ).toHaveCount(2);
});

test("the song playing has a menu too, which goes to its album and artist", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).click();
  const player = page.getByRole("region", { name: "Player" });

  await player.getByRole("button", { name: "More actions for Alpha" }).click();

  await expect(page.getByRole("menuitem", { name: "Play next" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Go to album" }).click();
  await expect(page.getByRole("heading", { name: "Unknown album" })).toBeVisible();
  expect(page.url()).toContain("#/album?");

  await player.getByRole("button", { name: "More actions for Alpha" }).click();
  await page.getByRole("menuitem", { name: "Go to artist" }).click();
  await expect(page.getByRole("heading", { name: "Unknown artist" })).toBeVisible();
  await player.getByRole("button", { name: "Next", exact: true }).click();

  await expect(player.getByText("Bravo", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unknown artist" })).toBeVisible();
  await expect(row(page, "Bravo")).toHaveAttribute("aria-current", "true");
});

test("a laptop's view keeps room for each song's title beside its cover", async ({ page }) => {
  await page.goto("/");
  const title = row(page, "Bravo").getByRole("cell").nth(1);
  await expect(title).toBeVisible();

  const box = await title.boundingBox();

  expect(box?.width).toBeGreaterThan(190);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("a large Library gives each song's title the row's free width", async ({ page }) => {
    await page.route("**/api/tracks", (route) => route.fulfill({ json: manySongs(500) }));
    await page.goto("/");
    const title = page
      .getByRole("row")
      .filter({ hasText: "Song 1" })
      .first()
      .getByRole("cell")
      .nth(1);
    await expect(title).toBeVisible();

    const table = await page.getByRole("table").boundingBox();
    const cell = await title.boundingBox();

    expect(cell?.width).toBeGreaterThan((table?.width ?? 0) * 0.6);
  });
});
