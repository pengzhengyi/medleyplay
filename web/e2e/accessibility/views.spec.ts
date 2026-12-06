/** @file Accessibility checks for browsing, account errors, and dialog states. */

import { expect, test } from "@playwright/test";

import { scan } from "./scan";

test.use({ colorScheme: "light" });

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test(
    "the sign-in error remains readable and announced",
    { tag: "@sign-in-error" },
    async ({ page }, info) => {
      await page.goto("/");
      const form = page.getByRole("form", { name: "Sign in" });
      await form.getByLabel("Username").fill("unregistered");
      await form.getByLabel("Password", { exact: true }).fill("not a registered account");
      await form.getByRole("button", { name: "Sign in" }).press("Enter");
      await expect(form.getByRole("alert")).toHaveText("The username or password is wrong.");
      await scan(page, "Sign-in error", info);
    },
  );
});

test(
  "the browsing views expose their loaded content",
  { tag: "@browse" },
  async ({ page }, info) => {
    const main = page.getByRole("main");
    await page.goto("/#/artists");
    const artist = main.getByRole("link", { name: /^Fixture artist\b/u });
    await expect(artist).toBeVisible();
    await scan(page, "Artists gallery", info);
    await artist.press("Enter");
    await expect(main.getByRole("heading", { name: "Fixture artist", exact: true })).toBeVisible();
    await expect(main.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
    await scan(page, "Artist details", info);
    await page.goto("/#/albums");
    const albums = main.getByRole("list", { name: "Albums", exact: true });
    await expect(albums.getByRole("link", { name: /\bFixture album\b/u })).toBeVisible();
    await scan(page, "Albums gallery", info);
    await page.goto("/#/search?q=Alpha");
    await expect(main.getByRole("heading", { name: /Results for .*Alpha/u })).toBeVisible();
    await expect(main.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
    await scan(page, "Search results", info);
  },
);

test(
  "Clean up and its section bar are accessible",
  { tag: "@clean-up" },
  async ({ page }, info) => {
    const main = page.getByRole("main");
    await page.goto("/#/clean-up");
    const sections = main.getByRole("navigation", { name: "Clean up sections" });
    await expect(sections.getByRole("button", { name: /waiting$/u }).first()).toBeVisible();
    await scan(page, "Clean up", info);
  },
);

test(
  "playlist and download empty states are accessible",
  { tag: "@empty-views" },
  async ({ page }, info) => {
    const main = page.getByRole("main");
    await page.goto("/#/playlists");
    await main.getByRole("link", { name: /^Favorites/u }).press("Enter");
    await expect(main.getByRole("heading", { name: "Favorites", exact: true })).toBeVisible();
    await expect(main.getByText(/^No favorites yet\./u)).toBeVisible();
    await scan(page, "Empty Favorites playlist", info);
    await page.goto("/#/downloaded");
    await expect(main.getByRole("heading", { name: "Downloads", exact: true })).toBeVisible();
    await expect(main.getByText(/^Nothing is downloaded yet\./u)).toBeVisible();
    await scan(page, "Empty Saved downloads view", info);
  },
);

test(
  "Edit details remains accessible while opening and after loading",
  {
    tag: "@edit-details",
  },
  async ({ page }, info) => {
    let resume: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await page.route(/\/api\/tracks\/\d+\/details$/u, async (route) => {
      await pending;
      await route.continue();
    });
    await page.goto("/");
    const more = page.getByRole("button", { name: "More actions for Alpha" });
    await more.press("Enter");
    const edit = page.getByRole("menuitem", { name: "Edit details…" });
    await expect(edit).toBeVisible();
    await scan(page, "Open track menu", info);
    await edit.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Edit details" });
    try {
      await expect(dialog.getByRole("status")).toHaveText("Reading the details…");
      await scan(page, "Edit details is loading", info);
    } finally {
      resume();
    }
    await expect(dialog.getByRole("textbox", { name: "Title", exact: true })).toBeVisible();
    await scan(page, "Edit details is loaded", info);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    await more.press("Enter");
    await edit.press("Enter");
    await dialog.locator("summary").filter({ hasText: "Fixture album" }).press("Enter");
    const disc = dialog.getByRole("spinbutton", { name: "Disc number" });
    await expect(disc).toHaveCount(0);
    const addDisc = dialog.getByRole("button", { name: "Add disc number" });
    await addDisc.focus();
    await scan(page, "Album fields with disc number hidden, dark phone", info);
    await addDisc.press("Enter");
    await expect(disc).toBeFocused();
    await scan(page, "Album fields with disc number open, dark phone", info);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  },
);

test("the host Devices dialog is accessible", { tag: "@devices" }, async ({ page }, info) => {
  await page.goto("/");
  const open = page.getByRole("button", { name: "Devices", exact: true });
  await open.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Devices", exact: true });
  await expect(dialog.getByRole("region", { name: "Listen on another device" })).toBeVisible();
  await scan(page, "Host Devices", info);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
});
