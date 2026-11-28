/** @file Short real-browser playback and layout checks for the compatibility matrix. */

import { type Page, expect, test } from "@playwright/test";

import { compatibilityApi } from "./compatibility-api";
import { COMPATIBILITY_ZIP_SECONDS } from "./fixtures";

const player = (page: Page) => page.getByRole("region", { name: "Player" });
const nowPlaying = (page: Page) => page.getByRole("dialog", { name: "Now Playing" });
const track = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const audio = (page: Page) => page.locator("audio");
const clock = (page: Page) =>
  audio(page).evaluate((element: HTMLAudioElement) => element.currentTime);

test.beforeAll(({ browser }, info) => {
  console.log(`${info.project.name}: ${browser.version()}`);
});

test(
  "plays, seeks, and opens and closes Now Playing",
  { tag: "@desktop" },
  async ({ page }, info) => {
    const clientOnly = info.project.dependencies.length === 0;
    const unexpected = clientOnly ? await compatibilityApi(page) : [];
    await page.goto("/");
    await track(page, "Alpha").click();
    await expect.poll(() => clock(page)).toBeGreaterThan(0.5);
    if (clientOnly) {
      await expect(page.getByRole("button", { name: "Play on: this device" })).toBeVisible();
    }

    const seek = player(page).getByRole("slider", { name: "Position" });
    const box = await seek.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) throw new Error("The seek bar is not laid out");
    await seek.click({ position: { x: box.width * 0.6, y: box.height / 2 } });
    await expect.poll(() => clock(page)).toBeGreaterThan(30);
    const sought = await clock(page);
    await expect.poll(() => clock(page)).toBeGreaterThan(sought + 0.25);

    await player(page).getByRole("button", { name: "Open Now Playing" }).click();
    await expect(nowPlaying(page)).toBeVisible();
    await nowPlaying(page).getByRole("button", { name: "Close Now Playing" }).click();
    await expect(nowPlaying(page)).not.toBeVisible();
    expect(unexpected).toEqual([]);
  },
);

test("prepares and plays the ZIP-backed Library track", { tag: "@host" }, async ({ page }) => {
  await page.goto("/");
  await track(page, "Delta").click();

  await expect(player(page).getByText("Delta", { exact: true })).toBeVisible();
  await expect
    .poll(() => audio(page).evaluate((element: HTMLAudioElement) => element.duration))
    .toBeCloseTo(COMPATIBILITY_ZIP_SECONDS);
  await expect.poll(() => clock(page)).toBeGreaterThan(0.5);
  const playing = await clock(page);
  await expect.poll(() => clock(page)).toBeGreaterThan(playing + 0.25);
});

test("playing and the Now Playing controls work by touch", { tag: "@phone" }, async ({ page }) => {
  await page.goto("/");
  await track(page, "Alpha").tap();
  await expect.poll(() => clock(page)).toBeGreaterThan(0.5);

  await player(page).getByRole("button", { name: "Open Now Playing" }).tap();
  const close = nowPlaying(page).getByRole("button", { name: "Close Now Playing" });
  await expect(close).toBeInViewport({ ratio: 1 });
  await close.tap();
  await expect(nowPlaying(page)).not.toBeVisible();
  const pause = player(page).getByRole("button", { name: "Pause", exact: true });
  await expect(pause).toBeInViewport({ ratio: 1 });
  await pause.tap();
  await expect
    .poll(() => audio(page).evaluate((element: HTMLAudioElement) => element.paused))
    .toBe(true);
});
