/** @file Accessibility checks for browsing, account errors, and dialog states. */

// cspell:ignore filechooser

import { expect, test, type Locator, type Page } from "@playwright/test";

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

async function tapVisible(page: Page, action: Locator) {
  await expect(action).toBeInViewport({ ratio: 1 });
  const box = await action.boundingBox();
  if (box === null) throw new Error("The action is not visible");
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

test.describe("primary actions on touch screens", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 820, height: 600 } });

  test("Save lyrics can be tapped without scrolling the tablet editor", async ({
    page,
    request,
  }) => {
    const tracks = (await (await request.get("/api/tracks")).json()) as {
      readonly id: number;
      readonly title: string;
    }[];
    const track = tracks.find(({ title }) => title === "Alpha");
    if (track === undefined) throw new Error("Missing the fixture Track");
    const text = Array.from({ length: 28 }, (_, line) => `Lyric line ${String(line + 1)}`).join(
      "\n",
    );
    expect(
      (
        await request.put(`/api/tracks/${String(track.id)}/lyrics`, {
          data: { text, instrumental: false },
        })
      ).ok(),
    ).toBe(true);
    await page.goto("/");
    await page.getByRole("button", { name: "More actions for Alpha" }).tap();
    await page.getByRole("menuitem", { name: "Edit details…" }).tap();
    const details = page.getByRole("dialog", { name: "Edit details", exact: true });
    await details.getByRole("button", { name: "Lyrics", exact: true }).tap();
    const editor = page.getByRole("dialog", { name: "Lyrics", exact: true });
    await expect(editor.getByRole("textbox")).toHaveValue(text);
    const save = editor.getByRole("button", { name: "Save lyrics", exact: true });
    await expect(save).toBeInViewport({ ratio: 1 });
    await editor.getByRole("button", { name: "Sync to the song" }).tap();
    const last = editor.getByRole("button", { name: "Lyric line 28", exact: true });
    await expect(save).toBeInViewport({ ratio: 1 });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    const writes: unknown[] = [];
    await page.route(`**/api/tracks/${String(track.id)}/lyrics`, async (route) => {
      if (route.request().method() === "PUT") writes.push(route.request().postDataJSON());
      await route.continue();
    });

    await tapVisible(page, save);

    await expect(details).toBeVisible();
    expect(writes).toHaveLength(1);
  });

  test("Use this cover stays in reach below a phone-sized preview", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByRole("button", { name: "More actions for Alpha" }).tap();
    await page.getByRole("menuitem", { name: "Edit details…" }).tap();
    const details = page.getByRole("dialog", { name: "Edit details", exact: true });
    await details.getByRole("button", { name: "Add album cover…" }).tap();
    const picture = page.getByRole("dialog", { name: "Add album cover" });
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      picture.getByRole("button", { name: "Choose a file…" }).press("Enter"),
    ]);
    await chooser.setFiles({
      name: "cover.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expect(picture.getByRole("button", { name: "Choose another…" })).toBeFocused();

    await tapVisible(page, picture.getByRole("button", { name: "Use this cover" }));

    await expect(picture).toBeHidden();
    await expect(details.getByRole("img", { name: "Cover" })).toHaveAttribute(
      "src",
      /^\/api\/covers\//u,
    );
  });

  test("Add stays in reach with a long list of playlists", async ({ page }) => {
    await page.route("**/api/playlists", (route) =>
      route.fulfill({
        json: Array.from({ length: 24 }, (_, index) => ({
          id: `fixture-${String(index + 1)}`,
          name: `Playlist ${String(index + 1)}`,
          builtin: null,
          rules: null,
          unreadable: "",
          track_ids: [],
          keep_downloaded: false,
        })),
      }),
    );
    await page.goto("/");
    await page.getByRole("button", { name: "More actions for Alpha" }).tap();
    await page.getByRole("menuitem", { name: "Add to playlist…" }).tap();
    const chooser = page.getByRole("dialog", { name: /to playlists/u });
    const add = chooser.getByRole("button", { name: "Add", exact: true });

    await expect(add).toBeDisabled();
    await expect(add).toBeInViewport({ ratio: 1 });
    await chooser.getByRole("checkbox", { name: /^Playlist 24\b/u }).check();
    await expect(chooser.getByRole("button", { name: "Add to 1 playlist" })).toBeInViewport({
      ratio: 1,
    });
  });

  test("Save stays in reach when track, album, and artist edits are ready on a phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    const saveIn = async (editor: Locator) => {
      const save = editor.getByRole("button", { name: "Save", exact: true });
      await expect(save).toBeEnabled();
      await expect(save).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(editor).toBeHidden();
    };

    await page.goto("/");
    await page.getByRole("button", { name: "More actions for Alpha" }).tap();
    await page.getByRole("menuitem", { name: "Edit details…" }).tap();
    const details = page.getByRole("dialog", { name: "Edit details", exact: true });
    await details.getByRole("textbox", { name: "Title", exact: true }).fill("Updated title");
    await saveIn(details);

    await page.goto("/#/album?artist=Fixture%20artist&name=Fixture%20album");
    await page.locator(".album-heading").getByRole("button", { name: "Edit details" }).tap();
    const album = page.getByRole("dialog", { name: "Edit album", exact: true });
    await album.getByRole("textbox", { name: "Album", exact: true }).fill("Updated album");
    await saveIn(album);

    await page.goto("/#/artists");
    const library = page.getByRole("main");
    await library.getByRole("link", { name: /^Fixture artist\b/u }).tap();
    await library.getByRole("button", { name: "Edit details" }).tap();
    const artist = page.getByRole("dialog", { name: "Edit artist", exact: true });
    await artist.getByLabel(/^Shown as/u).fill("Updated artist");
    await saveIn(artist);
  });
});
