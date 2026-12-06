import { type APIRequestContext, type Locator, type Page, expect, test } from "@playwright/test";

import type { Track } from "../src/api";

test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 844 } });

async function expectTouchTarget(target: Locator) {
  await expect(target).toBeVisible();
  await target.tap({ trial: true });
  const hit = await target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const middle = element.ownerDocument.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    return {
      label: element.getAttribute("aria-label") ?? element.textContent,
      width: box.width,
      height: box.height,
      reachable: element.contains(middle),
      covering:
        middle === null
          ? `outside the ${String(window.innerWidth)} × ${String(window.innerHeight)} viewport at ${String(box.x)}, ${String(box.y)}`
          : `${middle.tagName}.${middle.getAttribute("class") ?? ""}`,
    };
  });
  expect(hit.width, hit.label).toBeGreaterThanOrEqual(44);
  expect(hit.height, hit.label).toBeGreaterThanOrEqual(44);
  expect(hit.reachable, `${hit.label} is covered by ${hit.covering}`).toBe(true);
}

test("playback and seek targets remain distinct on a narrow phone", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).tap();
  const player = page.getByRole("region", { name: "Player" });
  await player.getByRole("button", { name: "Pause", exact: true }).tap();
  await expect(player.getByRole("slider", { name: "Position" })).toHaveAttribute(
    "aria-disabled",
    "false",
  );

  for (const name of ["Open Now Playing", "More actions for Alpha", "Previous", "Play", "Next"]) {
    await expectTouchTarget(player.getByRole("button", { name, exact: true }));
  }
  const position = player.getByRole("slider", { name: "Position" });
  await expectTouchTarget(position);
  const bar = await position.boundingBox();
  if (!bar) throw new Error("Missing seek bar.");
  await page.touchscreen.tap(bar.x + bar.width / 2, bar.y + 5);
  await expect(page.locator("audio")).toHaveJSProperty("currentTime", 30);
  await expect(page.locator("audio")).toHaveJSProperty("paused", true);

  const queueToggle = player.getByRole("button", { name: "Up next", exact: true });
  await queueToggle.tap();
  const queue = page.getByRole("region", { name: "Up next", exact: true });
  await expect(queue).toBeVisible();
  const [panel, deck] = await Promise.all([queue.boundingBox(), player.boundingBox()]);
  if (!panel || !deck) throw new Error("Missing player or queue bounds.");
  expect(panel.y + panel.height).toBeLessThan(deck.y);
  await queueToggle.tap();

  await player.getByRole("button", { name: "Open Now Playing" }).tap();
  const dialog = page.getByRole("dialog", { name: "Now Playing" });
  await expectTouchTarget(dialog.getByRole("slider", { name: "Position" }));
  const dialogQueueToggle = dialog.getByRole("button", { name: "Up next", exact: true });
  await expectTouchTarget(dialogQueueToggle);
  await expectTouchTarget(dialog.getByRole("button", { name: "Lyrics", exact: true }));
  await dialogQueueToggle.tap();
  const dialogQueue = dialog.getByRole("region", { name: "Up next", exact: true });
  const [overlay, title] = await Promise.all([
    dialogQueue.boundingBox(),
    dialog.locator(".np-where").boundingBox(),
  ]);
  if (!overlay || !title) throw new Error("Missing Now Playing queue or title.");
  const top = Math.max(overlay.y, title.y);
  const bottom = Math.min(overlay.y + overlay.height, title.y + title.height);
  expect(top).toBeLessThan(bottom);

  await page.touchscreen.tap(overlay.x + overlay.width / 2, (top + bottom) / 2);

  await expect(dialogQueue).toBeVisible();
  await expectTouchTarget(dialog.getByRole("button", { name: "Close Now Playing" }));
  await dialog.getByRole("button", { name: "Close Now Playing" }).tap();
  await expect(dialog).toHaveCount(0);
});

test("touching Settings controls does not require scrolling the page sideways", async ({
  page,
}) => {
  await page.goto("/#/settings");
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  await expect(page.getByText("Import ratings", { exact: true })).toBeVisible();
  await expectTouchTarget(sections.getByRole("button", { name: "Fold all" }));
  expect(await page.locator("html").evaluate((root) => root.scrollWidth)).toBe(320);

  await sections.getByRole("button", { name: "Fold all" }).tap();
  const appearance = page.getByRole("button", { name: "Appearance", exact: true });
  await expect(appearance).toHaveAttribute("aria-expanded", "false");
  await expectTouchTarget(appearance);
  await appearance.tap();
  await expect(appearance).toHaveAttribute("aria-expanded", "true");
});

test("a tap outside the album song list closes it in the player and Now Playing", async ({
  page,
  request,
}) => {
  const response = await request.get("/api/tracks");
  await expect(response).toBeOK();
  const tracks = (await response.json()) as Track[];
  await page.route("**/api/tracks", (route) =>
    route.fulfill({
      json: tracks.map((track) =>
        track.title === "Alpha"
          ? { ...track, album: "Evening album", kind: "album", kind_reason: "named" }
          : track,
      ),
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).tap();
  const player = page.getByRole("region", { name: "Player" });
  const nowPlaying = page.getByRole("dialog", { name: "Now Playing" });
  const lyrics = nowPlaying.getByRole("button", { name: "Lyrics", exact: true });
  for (const place of [player, nowPlaying]) {
    if (place === nowPlaying) {
      await player.getByRole("button", { name: "Open Now Playing" }).tap();
    }
    const mark = place.getByRole("button", { name: /^Album: Evening album/u });
    const list = place.getByRole("region", { name: "Songs of Evening album" });
    await mark.tap();
    await expect(list).toBeVisible();
    await list.getByText("One file, not yet split into its songs.").tap();
    await expect(list).toBeVisible();

    const outside =
      place === player ? page.getByRole("heading", { name: "Library", exact: true }) : lyrics;
    await outside.tap();

    await expect(mark).toHaveAttribute("aria-expanded", "false");
    await expect(list).toHaveCount(0);
  }
  await expect(nowPlaying).toBeVisible();
  await expect(lyrics).toHaveAttribute("aria-pressed", "false");
});

async function openAlbumSongList(page: Page, request: APIRequestContext, songCount: number) {
  const response = await request.get("/api/tracks");
  await expect(response).toBeOK();
  const file = ((await response.json()) as Track[]).find((track) => track.title === "Alpha");
  if (file === undefined) throw new Error("Missing Alpha fixture.");
  const ready = await request.post(`/api/tracks/${String(file.id)}/playback`);
  await expect(ready).toBeOK();
  const playback: unknown = await ready.json();
  const album = "Evening album";
  const length = Math.floor(60_000 / songCount);
  await page.route("**/api/tracks", (route) =>
    route.fulfill({
      json: [
        { ...file, album, kind: "album", kind_reason: "named", split: true },
        ...Array.from({ length: songCount }, (_, index) => ({
          ...file,
          id: 90001 + index,
          title: `Song ${String(index + 1)}`,
          album,
          track_number: index + 1,
          duration_ms: length,
          segment_of: file.id,
          segment_start_ms: index * length,
        })),
      ],
    }),
  );
  await page.route("**/api/tracks/*/playback", (route) => route.fulfill({ json: playback }));
  await page.addInitScript(() => {
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/#/albums");
  await page.getByRole("button", { name: "Play every album" }).tap();
  const player = page.getByRole("region", { name: "Player" });
  await player.getByRole("button", { name: "Open Now Playing" }).tap();
  const dialog = page.getByRole("dialog", { name: "Now Playing" });
  const mark = dialog.getByRole("button", { name: /^Album: Evening album/u });
  await mark.tap();
  return { mark, list: dialog.getByRole("region", { name: `Songs of ${album}` }) };
}

test("the album song list flips when only the other side fits", async ({ page, request }) => {
  const { mark, list } = await openAlbumSongList(page, request, 5);
  await expect(list).toBeInViewport({ ratio: 1 });
  const [button, popup] = await Promise.all([mark.boundingBox(), list.boundingBox()]);
  if (button === null || popup === null) throw new Error("Missing album list bounds.");
  expect(popup.y + popup.height).toBeLessThan(button.y);
  await expect(list.getByRole("button", { name: /^Song 5, /u })).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 1280, height: 1024 });
  await expect
    .poll(async () => {
      const [markBox, listBox] = await Promise.all([mark.boundingBox(), list.boundingBox()]);
      return markBox !== null && listBox !== null && listBox.y > markBox.y + markBox.height;
    })
    .toBe(true);
  await expect(list).toBeInViewport({ ratio: 1 });
});

test("a long album song list fits the window and can scroll to its last song after resizing", async ({
  page,
  request,
}) => {
  const { mark, list } = await openAlbumSongList(page, request, 30);
  await expect(list).toBeInViewport({ ratio: 1 });
  const last = list.getByRole("button", { name: /^Song 30, /u });
  await expect(last).not.toBeInViewport();

  await page.setViewportSize({ width: 320, height: 540 });
  await expect(list).toBeInViewport({ ratio: 1 });
  const before = await list.evaluate((node) => node.scrollTop);
  await last.scrollIntoViewIfNeeded();

  expect(await list.evaluate((node) => node.scrollTop)).toBeGreaterThan(before);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(mark).toBeInViewport({ ratio: 1 });
  await expect(mark).toHaveAttribute("aria-expanded", "true");
});

test("Now Playing gives the volume its own row when enlarged text makes the controls too wide", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Alpha", exact: true }).tap();
  const player = page.getByRole("region", { name: "Player" });
  await player.getByRole("button", { name: "Open Now Playing" }).tap();
  const dialog = page.getByRole("dialog", { name: "Now Playing" });
  await page.addStyleTag({ content: "html { font-size: 24px; }" });
  const upNext = dialog.getByRole("button", { name: "Up next", exact: true });
  const lyrics = dialog.getByRole("button", { name: "Lyrics", exact: true });
  const down = dialog.getByRole("button", { name: "Volume down", exact: true });
  const up = dialog.getByRole("button", { name: "Volume up", exact: true });
  const volume = dialog.getByRole("slider", { name: "Volume", exact: true });

  for (const layout of ["narrow phone", "wide window with lyrics hidden"]) {
    if (layout === "wide window with lyrics hidden") {
      await page.setViewportSize({ width: 1024, height: 650 });
      await expect(lyrics).toHaveAttribute("aria-pressed", "true");
      await lyrics.tap();
      await expect(lyrics).toHaveAttribute("aria-pressed", "false");
    }

    await expectTouchTarget(upNext);
    await expectTouchTarget(lyrics);
    await expectTouchTarget(down);
    await expectTouchTarget(up);
    const [left, right, slider] = await Promise.all([
      upNext.boundingBox(),
      lyrics.boundingBox(),
      volume.boundingBox(),
    ]);
    if (!left || !right || !slider) throw new Error("Missing Now Playing controls.");

    expect(Math.abs(left.y - right.y), layout).toBeLessThanOrEqual(1);
    expect(slider.y, layout).toBeGreaterThan(left.y + left.height);
    expect(slider.width, layout).toBeGreaterThanOrEqual(48);
    expect(
      Math.abs(slider.x + slider.width / 2 - (left.x + right.x + right.width) / 2),
      layout,
    ).toBeLessThanOrEqual(1);
  }
});

test.describe("coarse pointer on a wide screen", () => {
  test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });

  test("opens row actions without hovering and sets a column width by touch", async ({ page }) => {
    await page.goto("/");
    const row = page.getByRole("row", { name: /\bAlpha\b/u });
    const more = row.getByRole("button", { name: "More actions for Alpha" });
    await expect(more).toHaveCSS("opacity", "1");
    await expectTouchTarget(more);
    await more.tap();
    await expect(page.getByRole("menuitem", { name: "Play next" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByText("Columns", { exact: true }).tap();
    const width = page.getByRole("spinbutton", { name: "Artist width in pixels" });
    const reset = page.getByRole("button", { name: "Reset Artist width" });
    await expectTouchTarget(width);
    await expectTouchTarget(reset);
    const [inputBox, resetBox] = await Promise.all([width.boundingBox(), reset.boundingBox()]);
    if (!inputBox || !resetBox) throw new Error("Missing column controls.");
    expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(resetBox.x);
    await width.tap();
    await width.fill("135");
    await page.getByRole("checkbox", { name: "Artist", exact: true }).focus();
    const artist = page.getByRole("columnheader", { name: "Artist", exact: true });
    await expect(artist).toHaveCSS("width", "135px");
    await reset.tap();
    await expect(artist).not.toHaveCSS("width", "135px");
  });

  test.describe("a phone in landscape", () => {
    test.use({ viewport: { width: 844, height: 390 } });

    for (const [width, height] of [
      [844, 390],
      [844, 500],
      [1100, 390],
    ] as const) {
      test(`the Library and Now Playing controls stay reachable in landscape at ${String(width)} by ${String(height)}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        await page.goto("/");
        await page.getByRole("button", { name: "Alpha", exact: true }).tap();

        const player = page.getByRole("region", { name: "Player" });
        await expectTouchTarget(player.getByRole("button", { name: "Pause", exact: true }));
        await player.getByRole("button", { name: "Pause", exact: true }).tap();
        await player.getByRole("button", { name: "Open Now Playing" }).tap();
        const dialog = page.getByRole("dialog", { name: "Now Playing" });
        const queueToggle = dialog.getByRole("button", { name: "Up next", exact: true });
        for (const lyricsOn of [true, false]) {
          const lyrics = dialog.getByRole("button", { name: "Lyrics", exact: true });
          await expect(lyrics).toHaveAttribute("aria-pressed", String(lyricsOn));
          await expectTouchTarget(dialog.getByRole("button", { name: "Play", exact: true }));
          await expectTouchTarget(queueToggle);
          await queueToggle.tap();
          await expect(dialog.getByRole("region", { name: "Up next", exact: true })).toBeVisible();
          await queueToggle.tap();
          if (lyricsOn) await lyrics.tap();
        }
      });
    }
  });
});
