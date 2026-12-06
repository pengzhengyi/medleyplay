/** @file Accessibility checks of rendered states and keyboard or touch behavior. */

import { type Locator, type Page, expect, test } from "@playwright/test";
import type { Result } from "axe-core";

import type { Track } from "../../src/api";
import { chooseListDisplay, displayTrigger } from "../list-display";
import { requireAccessible, scan } from "./scan";

const main = (page: Page) => page.getByRole("main");
const player = (page: Page) => page.getByRole("region", { name: "Player" });
const ALBUM = "/#/album?artist=Fixture+artist&name=Fixture+album";

test(
  "the gate distinguishes a rule error from an inconclusive result",
  {
    tag: "@gate-errors",
  },
  () => {
    const rule = (id: string): Result => ({
      id,
      description: id,
      help: id,
      helpUrl: "",
      tags: [],
      nodes: [],
    });
    const clean = {
      passes: [rule("button-name")],
      violations: [],
      incomplete: [rule("color-contrast")],
    };
    const crash = {
      ...rule("color-contrast"),
      error: { name: "Error", message: "rule crashed", stack: "" },
    };

    expect(() => {
      requireAccessible(clean);
    }).not.toThrow();
    expect(() => {
      requireAccessible({ ...clean, incomplete: [crash] });
    }).toThrow("Accessibility rules failed to run: color-contrast: rule crashed");
  },
);

test(
  "the gate rejects low contrast in real markup",
  { tag: "@gate-control" },
  async ({ page }, info) => {
    await page.setContent(
      '<!doctype html><html lang="en"><title>Control</title><main><h1>Player</h1><button style="color:#aaa;background:#fff">Play</button></main></html>',
    );
    await expect(scan(page, "Deliberately unreadable Play button", info)).rejects.toThrow(
      /color-contrast:.*Play/u,
    );
  },
);

test(
  "the loaded Library is accessible in the default light theme",
  { tag: "@library" },
  async ({ page }, info) => {
    await page.goto("/#/library");
    await expect(main(page).getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to main content" })).toBeFocused();
    const alpha = main(page).getByRole("row", { name: /\bAlpha\b/u });
    await alpha.getByRole("button", { name: "1 star", exact: true }).focus();
    await scan(page, "Library, light", info);
  },
);

test(
  "Settings remains readable with a user-selected light accent",
  { tag: "@settings" },
  async ({ page }, info) => {
    await page.addInitScript(() => {
      localStorage.setItem("medleyplay.accent", "#767676");
    });
    await page.goto("/#/settings");
    await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
    await scan(page, "Settings, chosen accent", info);

    await page.route("**/api/lan-sharing", (route) =>
      route.fulfill({
        json: {
          current: { id: "home", stamp: "home-at-23", address: "192.168.10.23" },
          profiles: [
            { id: "home", nickname: "Home", mode: "manual", revision: 1 },
            { id: "office", nickname: "Office", mode: "off", revision: 2 },
          ],
          url: null,
          issue: null,
          starting: false,
        },
      }),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("button", { name: "Go to Network" }).press("Enter");
    const sharing = main(page).getByRole("region", { name: "LAN sharing" });
    const current = sharing.getByRole("group", { name: "Current network" });
    await expect(current.getByRole("textbox", { name: "Nickname" })).toHaveValue("Home");
    await expect(sharing.getByRole("button", { name: "Start sharing" })).toBeVisible();
    await current.getByRole("combobox", { name: "Sharing mode" }).focus();
    await expect(current.getByRole("combobox", { name: "Sharing mode" })).toBeFocused();
    await scan(page, "LAN sharing settings, phone width", info);
  },
);

test(
  "the named album and its matching dialog are accessible in dark mode",
  {
    tag: "@album",
  },
  async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(ALBUM);
    await expect(main(page).getByRole("heading", { name: "Fixture album" })).toBeVisible();
    await expect(main(page).getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
    const match = page.getByRole("button", { name: "Auto-Match lyrics" });
    await expect(match).toBeVisible();
    await scan(page, "Album, dark", info);
    await match.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Match lyrics" });
    await expect(dialog.getByRole("button", { name: "Lyrics for Alpha" })).toBeVisible();
    await scan(page, "Match lyrics, dark", info);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(match).toBeFocused();
  },
);

test(
  "Now Playing opens by keyboard and returns focus",
  { tag: "@now-playing" },
  async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.route("**/api/me/preferences", (route) =>
      route.fulfill({ json: { lyrics_match_confirmation: "ask", revision: 1 } }),
    );
    await page.goto("/");
    await main(page).getByRole("button", { name: "Alpha", exact: true }).press("Enter");
    await expect(player(page).getByRole("button", { name: "Pause" })).toBeVisible();
    const open = player(page).getByRole("button", { name: "Open Now Playing" });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Now Playing" });
    await expect(dialog.getByRole("button", { name: "Close Now Playing" })).toBeVisible();
    await expect(dialog.locator(":focus")).toHaveCount(1);
    await scan(page, "Now Playing, reduced motion", info);
    const more = dialog.getByRole("button", { name: "More actions for Alpha" });
    await more.press("Enter");
    await page.getByRole("menuitem", { name: "Match lyrics…" }).press("Enter");
    const lyrics = page.getByRole("dialog", { name: "Lyrics" });
    await expect(lyrics.getByRole("button", { name: "Match lyrics" })).toBeVisible();
    await scan(page, "Now Playing song lyrics confirmation", info);
    await page.keyboard.press("Escape");
    await expect(lyrics).toBeHidden();
    await expect(more).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
  },
);

test(
  "skip navigation at 320 pixels preserves Settings and exposes the focused control",
  {
    tag: "@keyboard-reflow",
  },
  async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto("/");
    await main(page).getByRole("button", { name: "Alpha", exact: true }).press("Enter");
    await expect(player(page).getByRole("button", { name: "Pause" })).toBeVisible();
    await page
      .getByRole("navigation", { name: "Views" })
      .getByRole("link", { name: "Settings" })
      .press("Enter");
    await expect(main(page).getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    const skip = page.getByRole("link", { name: "Skip to main content" });
    for (let steps = 0; steps < 35; steps++) {
      if (await skip.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press("Shift+Tab");
    }
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(main(page)).toBeFocused();
    await expect(page).toHaveURL(/#\/settings$/u);
    await page.keyboard.press("Tab");
    const appearance = main(page).getByRole("button", { name: "Go to Appearance" });
    await expect(appearance).toBeFocused();
    await expectReachable(appearance);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(appearance).toBeFocused();
    await page.keyboard.press("Enter");
    const section = main(page).getByRole("button", { name: "Appearance", exact: true });
    await expect(section).toBeFocused();
    await expect(section).toHaveAttribute("aria-expanded", "true");
    await expectReachable(section);
  },
);

test(
  "a long windowed queue exposes list positions and reachable controls in both player layouts",
  { tag: "@windowed-queue" },
  async ({ page, request }, info) => {
    const response = await request.get("/api/tracks");
    const tracks = (await response.json()) as Track[];
    const alpha = tracks.find((track) => track.title === "Alpha");
    if (!alpha) throw new Error("Missing Alpha fixture.");
    const queued = Array.from({ length: 500 }, (_, index) => ({
      ...alpha,
      id: 10_000 + index,
      title: `Long queue ${String(index + 1).padStart(3, "0")}`,
    }));
    await page.route("**/api/tracks", (route) => route.fulfill({ json: [alpha, ...queued] }));
    await page.goto("/");
    await main(page).getByRole("button", { name: "Alpha", exact: true }).press("Enter");
    await player(page).getByRole("button", { name: "Pause", exact: true }).press("Enter");
    const queue = page.locator("#queue");
    await expect(queue.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "500");
    await expect.poll(() => queue.getByRole("listitem").count()).toBeLessThan(40);
    await queue.getByRole("button", { name: "Reorder Long queue 001", exact: true }).focus();
    await expect(page.locator('.control-hint[data-state="closed"]')).toHaveCount(0);
    await scan(page, "Windowed queue in Library", info);
    await page.keyboard.press("Space");
    for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Space");
    await expect(
      queue.getByRole("button", { name: "Reorder Long queue 001", exact: true }),
    ).toBeFocused();
    await player(page).getByRole("button", { name: "Open Now Playing" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Now Playing" });
    await dialog.getByRole("button", { name: "Up next", exact: true }).press("Enter");
    const modalQueue = dialog.locator("#now-playing-queue");
    await expect(modalQueue.getByRole("listitem").first()).toHaveAttribute("aria-setsize", "500");
    await modalQueue
      .getByRole("button", { name: /^Reorder / })
      .first()
      .focus();
    await expect(page.locator('.control-hint[data-state="closed"]')).toHaveCount(0);
    await scan(page, "Windowed queue in Now Playing", info);
    await chooseListDisplay(page, displayTrigger(modalQueue), "All", "keyboard");
    await expect(modalQueue.getByRole("listitem")).toHaveCount(500);
  },
);

test.describe("coarse pointer", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test(
    "Up next is reachable and supports moving a song without dragging",
    { tag: "@touch-queue" },
    async ({ page }, info) => {
      await page.goto("/");
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
      await main(page).getByRole("button", { name: "Alpha", exact: true }).tap();
      await player(page).getByRole("button", { name: "Pause" }).tap();
      await player(page).getByRole("button", { name: "Up next", exact: true }).tap();
      const queue = page.getByRole("region", { name: "Up next", exact: true });
      const move = queue.getByRole("button", { name: "Up next actions for Charlie" });
      await expect(move).toBeVisible();
      await scan(page, "Library and open Up next, coarse pointer", info);
      await move.tap();
      const menu = page.getByRole("menu", { name: "Up next actions for Charlie" });
      await menu.getByRole("menuitem", { name: "Move to top" }).tap();
      await expect(queue.getByRole("button", { name: /^Reorder/u }).first()).toHaveAccessibleName(
        "Reorder Charlie",
      );
      await expect(move).toBeFocused();

      await page.setViewportSize({ width: 820, height: 665 });
      await queue.getByRole("button", { name: "Minimize queue" }).tap();
      const expand = queue.getByRole("button", { name: "Expand queue" });
      await expect(expand).toBeVisible();
      await expect(queue.getByRole("listitem")).toHaveCount(1);
      const actions = queue.getByRole("button", { name: "Up next actions for Charlie" });
      await expect(actions).toBeVisible();

      for (const width of [320, 820]) {
        await page.setViewportSize({ width, height: 665 });
        const [viewBox, expandBox, timerBox, clearBox, actionsBox] = await Promise.all([
          queue.getByRole("combobox", { name: "Up next or History" }).boundingBox(),
          expand.boundingBox(),
          queue.getByRole("button", { name: "Sleep timer" }).boundingBox(),
          queue.getByRole("button", { name: "Clear Up next" }).boundingBox(),
          actions.boundingBox(),
        ]);
        if (!viewBox || !expandBox || !timerBox || !clearBox || !actionsBox) {
          throw new Error("Missing compact controls.");
        }
        const headerCenter = expandBox.y + expandBox.height / 2;
        expect(viewBox.y + viewBox.height / 2).toBeCloseTo(headerCenter, 0);
        expect(timerBox.y + timerBox.height / 2).toBeCloseTo(headerCenter, 0);
        expect(clearBox.y + clearBox.height / 2).toBeCloseTo(headerCenter, 0);
        expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(timerBox.x);
        expect(timerBox.x + timerBox.width).toBeLessThanOrEqual(clearBox.x);
        expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(expandBox.x);
        expect(actionsBox.y).toBeGreaterThanOrEqual(expandBox.y + expandBox.height);
      }
      await scan(page, "Minimized Up next, touch tablet", info);
      await expand.press("Enter");
      const minimize = queue.getByRole("button", { name: "Minimize queue" });
      await expect(minimize).toBeFocused();
      await expect(queue.getByRole("button", { name: /^Reorder/u })).toHaveCount(2);

      await page.setViewportSize({ width: 820, height: 300 });
      await player(page).evaluate((element) => {
        element.style.minHeight = "175px";
      });
      await expect(minimize).toBeInViewport({ ratio: 1 });
      await minimize.tap();
      const next = queue.getByRole("button", { name: "Up next actions for Charlie" });
      await next.scrollIntoViewIfNeeded();
      await expect(next).toBeInViewport({ ratio: 1 });

      await page.setViewportSize({ width: 820, height: 665 });
      const clear = queue.getByRole("button", { name: "Clear Up next" });
      await clear.press("Enter");
      await expect(queue.getByText("Nothing queued.")).toBeVisible();
      await expect(clear).toBeDisabled();
      await expect(queue.getByRole("combobox", { name: "Up next or History" })).toBeFocused();
    },
  );
});

test(
  "a tall player leaves room to scroll and operate the queue on a tablet",
  { tag: "@queue-clearance" },
  async ({ page, request }) => {
    const tracks = (await (await request.get("/api/tracks")).json()) as Track[];
    const sample = tracks.find((track) => track.title === "Alpha");
    if (sample === undefined) throw new Error("Missing Alpha fixture.");
    await page.route("**/api/tracks", (route) =>
      route.fulfill({
        json: [
          { ...sample, title: "First song" },
          ...Array.from({ length: 20 }, (_, i) => ({
            ...sample,
            id: 10_000 + i,
            title: `Queued song ${String(i + 1).padStart(2, "0")}`,
          })),
        ],
      }),
    );
    await page.setViewportSize({ width: 820, height: 640 });
    await page.goto("/");
    await main(page).getByRole("button", { name: "First song", exact: true }).click();
    const play = player(page);
    await play.getByRole("button", { name: "Pause" }).click();
    await play.getByRole("button", { name: "Up next", exact: true }).click();
    const queue = page.getByRole("region", { name: "Up next", exact: true });
    await expect(queue.getByRole("button", { name: /^Reorder/u })).toHaveCount(20);

    await play.evaluate((element) => {
      element.style.paddingBlockEnd = "8rem";
    });

    for (const width of [820, 1180]) {
      await page.setViewportSize({ width, height: 640 });
      await expect
        .poll(async () => {
          const [panel, deck] = await Promise.all([queue.boundingBox(), play.boundingBox()]);
          return panel && deck ? deck.y - (panel.y + panel.height) : -1;
        })
        .toBeGreaterThanOrEqual(6);
      const last = queue.getByRole("button", { name: "Up next actions for Queued song 20" });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      await expect(queue.getByRole("button", { name: "Minimize queue" })).toBeInViewport({
        ratio: 1,
      });
    }
  },
);

async function expectReachable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 1 });
  await expect(control).not.toHaveCSS("outline-style", "none");
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const top = document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        );
        return top !== null && element.contains(top);
      }),
    )
    .toBe(true);
}
