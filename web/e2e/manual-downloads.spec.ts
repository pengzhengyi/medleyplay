/**
 * @file Adding music from Bilibili against `tube`, the test plugin that stands in for it:
 * a code or link, a video that can't be read, a failed Download, and a file added by hand.
 *
 * Each test uses a video of its own, since the tests share one server.
 */

import { type Page, expect as baseExpect, test } from "@playwright/test";

import { addBilibili } from "./add-bilibili";

// Playback runs on the audio clock, which a busy machine slows; waits allow for that.
const expect = baseExpect.configure({ timeout: 15_000 });

/** A silent 8 kHz, 8-bit, mono WAV file of `seconds` seconds. */
function wavFile(name: string, seconds: number) {
  const samples = Buffer.alloc(8000 * seconds, 0x80);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(8000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  return { name, mimeType: "audio/wav", buffer: Buffer.concat([header, samples]) };
}

/** Search Bilibili for `text`, which opens the add dialog. */
async function lookUp(page: Page, text: string) {
  await page.goto("/");
  await page.getByRole("radio", { name: "Bilibili" }).check();
  const box = page.getByRole("combobox", { name: "Search" });
  await box.fill(text);
  await box.press("Enter");
  return page.getByRole("dialog", { name: "Add from Bilibili" });
}

const row = (page: Page, title: string) =>
  page.getByRole("row").filter({ has: page.getByRole("button", { name: title, exact: true }) });

test("a video lookup resumes from the old Find bookmark and stays dismissed", async ({ page }) => {
  const code = "BVresume";
  const dialog = await lookUp(page, `https://www.bilibili.com/video/${code}`);
  await dialog.getByRole("checkbox", { name: "Edit titles and artists" }).check();
  await expect(dialog.getByRole("textbox", { name: "Title of part 1" })).toHaveValue(code);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.goto("/#/downloads?section=find");
  await page.reload();

  const lookups = page.getByRole("region", { name: "Awaiting your choice" });
  const saved = lookups.getByRole("listitem").filter({ hasText: code });
  await saved.getByRole("button", { name: "Review" }).click();
  await dialog.getByRole("checkbox", { name: "Edit titles and artists" }).check();
  await expect(dialog.getByRole("textbox", { name: "Title of part 1" })).toHaveValue(code);
  await dialog.getByRole("button", { name: "Close" }).click();
  await saved.getByRole("button", { name: "Dismiss" }).click();
  await expect(saved).toHaveCount(0);
  await page.reload();
  await expect(lookups.getByRole("heading", { name: "Awaiting your choice" })).toBeFocused();
  await expect(saved).toHaveCount(0);
  await expect(row(page, code)).toHaveCount(0);
});

for (const width of [390, 1280]) {
  test(`a lookup can continue in the background without leaving the page at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    const running = { id: 801, label: "BV1Xx41117Tz", state: "running", message: "", result: null };
    let submitted = false;
    let ready = false;
    let submissions = 0;
    await page.route("**/api/links/lookups", async (route) => {
      if (route.request().method() === "POST") {
        submitted = true;
        submissions++;
        await route.fulfill({ status: 202, json: running });
      } else {
        await route.fulfill({
          json: submitted
            ? [ready ? { ...running, state: "succeeded", label: "Night Drive" } : running]
            : [],
        });
      }
    });
    await page.goto("/#/library");
    await page.getByRole("radio", { name: "Bilibili" }).check();
    const search = page.getByRole("combobox", { name: "Search" });
    await search.fill(running.label);
    await search.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add from Bilibili" });
    const background = dialog.getByRole("button", { name: "Continue in background" });
    await expect(background).toBeInViewport({ ratio: 0.99 });

    await background.press("Enter");

    await expect(dialog).toBeHidden();
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(/#\/library$/u);
    const downloads = page.getByRole("link", { name: "Downloads, 1 open video lookup" });
    await expect(downloads).toBeInViewport({ ratio: 0.99 });
    await expect(downloads).toContainText("1");
    await page.reload();
    await downloads.click();
    const choices = page.getByRole("region", { name: "Awaiting your choice" });
    await expect(choices.getByRole("heading")).toBeFocused();
    await expect(choices.getByRole("button", { name: "Cancel lookup" })).toBeVisible();

    ready = true;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

    await expect(choices.getByText("Ready to review")).toBeVisible();
    await expect(choices.getByRole("button", { name: "Review" })).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(downloads).toContainText("1");
    expect(submissions).toBe(1);

    if (width === 1280) {
      await page.getByRole("button", { name: "Minimize the rail" }).click();
      await page.getByRole("button", { name: /^Downloads: choose a view/u }).click();
      await page.getByRole("menuitem", { name: "Downloads, 1 open video lookup" }).press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(choices.getByRole("heading")).toBeFocused();
    }
  });
}

test("on a phone, Downloads tabs scroll between the two visible action icons", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/downloads");
  const shortcuts = page.getByRole("navigation", { name: "Downloads shortcuts" });
  const search = shortcuts.getByRole("button", { name: "Search", exact: true });
  const storage = shortcuts.getByRole("link", { name: "Inspect storage" });
  const downloading = shortcuts.getByRole("tab", { name: "Downloading", exact: true });
  const downloaded = shortcuts.getByRole("tab", { name: "Downloaded", exact: true });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(storage).toBeInViewport({ ratio: 1 });
  await expect(search.getByText("Search", { exact: true })).toBeHidden();
  await expect(storage.getByText("Inspect storage", { exact: true })).toBeHidden();
  await expect(downloading).toBeInViewport({ ratio: 1 });
  await expect(downloaded).not.toBeInViewport({ ratio: 0.99 });

  await downloaded.focus();

  await expect(downloaded).toBeInViewport({ ratio: 0.99 });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(storage).toBeInViewport({ ratio: 1 });

  await search.click();

  await expect(page.getByRole("radio", { name: "Bilibili" })).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Search" })).toBeFocused();
  await expect(page).toHaveURL(/#\/downloads$/u);
});

test("a Bilibili code opens the add dialog, and adding it makes a Track that downloads", async ({
  page,
}) => {
  const dialog = await lookUp(page, "BV1Xx41117Tz");
  await dialog.getByRole("checkbox", { name: "Edit titles and artists" }).check();
  await expect(dialog.getByText("【MV】Night Drive")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Title of part 1" })).toHaveValue("Night Drive");

  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await expect(page.getByText("Added 1 song. They are downloading.")).toBeVisible();
  await expect(
    row(page, "Night Drive").getByRole("button", { name: "Favorite Night Drive" }),
  ).toBeVisible();
  await expect(
    row(page, "Night Drive").getByRole("button", { name: /^Download failed/ }),
  ).toBeHidden();
});

test("a failed Download says so, and the file added by hand plays", async ({ page }, testInfo) => {
  // Each attempt adds its own video, since an earlier attempt's stays in the Library.
  const video = `BVrefused${String(testInfo.repeatEachIndex)}r${String(testInfo.retry)}`;
  const dialog = await lookUp(page, `https://www.bilibili.com/video/${video}`);
  await dialog.getByRole("checkbox", { name: "Edit titles and artists" }).check();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await row(page, video)
    .getByRole("button", { name: /^Download failed/ })
    .click();
  await expect(page.getByRole("menu")).toContainText("Bilibili refused the login.");

  await page.getByRole("menuitem", { name: "Add the file…" }).click();
  const adding = page.getByRole("dialog", { name: `Add the file for “${video}”` });
  await expect(adding.getByRole("status")).toHaveText(
    "The download failed: Bilibili refused the login.",
  );
  await expect(adding.getByText("yt-dlp --proxy", { exact: false })).toBeVisible();
  await expect(
    adding.getByText(`https://www.bilibili.com/video/${video}?p=1`).first(),
  ).toBeVisible();
  await adding.getByLabel("File").setInputFiles(wavFile("refused.wav", 5));
  await adding.getByRole("button", { name: "Add", exact: true }).click();

  await expect(page.getByText(`Added the file for “${video}”.`)).toBeVisible();
  await expect(row(page, video).getByRole("button", { name: /^Download failed/ })).toBeHidden();
  await page.getByRole("button", { name: video, exact: true }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((audio: HTMLAudioElement) => audio.currentTime))
    .toBeGreaterThan(0.5);
});

test(
  "dismissing a failed download hides the song in open Library and Clean up tabs",
  { tag: "@catalog-removal" },
  async ({ page, request }) => {
    const title = "Dismissed download fixture";
    await addBilibili(request, "https://www.bilibili.com/video/BVSignedIn", title, "Blue Room");
    await page.goto("/#/downloads");
    await page.getByRole("tab", { name: "Action needed" }).click();
    const failed = page.getByRole("button", {
      name: `Download failed: why, and what to do, for ${title}`,
    });
    await expect(failed).toBeVisible();

    const library = await page.context().newPage();
    const cleanup = await page.context().newPage();
    try {
      await library.goto("/");
      await expect(row(library, title)).toBeVisible();
      await cleanup.goto("/#/clean-up");
      const review = cleanup.getByRole("region", { name: "Missing artist or album" });
      const missing = review.getByText(title, { exact: true });
      await expect(missing).toBeVisible();
      await failed.click();

      await page.getByRole("menuitem", { name: "Dismiss failed download" }).click();

      await expect(failed).toHaveCount(0);
      await expect(row(library, title)).toHaveCount(0);
      await expect(missing).toHaveCount(0);
      await library.reload();
      await expect(library.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
      await expect(row(library, title)).toHaveCount(0);
    } finally {
      await library.close();
      await cleanup.close();
    }
  },
);

test("a video that cannot be read is added on the details given, then gets its file from the menu", async ({
  page,
}) => {
  const dialog = await lookUp(page, "https://www.bilibili.com/video/BVdown?p=2");
  await expect(dialog.getByRole("alert")).toContainText("The site couldn’t be reached.");
  await expect(dialog.getByRole("spinbutton", { name: "Part number for row 1" })).toHaveValue("2");
  await dialog.getByRole("textbox", { name: "Title of part 2" }).fill("Side B");
  await dialog.getByRole("textbox", { name: "Artist of part 2" }).fill("Blue Room");

  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await expect(row(page, "Side B")).toBeVisible();
  await page.getByRole("button", { name: "More actions for Side B" }).click();
  await page.getByRole("menuitem", { name: "Add the file yourself…" }).click();
  const adding = page.getByRole("dialog", { name: "Add the file for “Side B”" });
  await page.setViewportSize({ width: 320, height: 568 });
  const add = adding.getByRole("button", { name: "Add", exact: true });
  const file = adding.getByLabel("File");
  const invalidName = `${"long-filename-".repeat(18).slice(0, 251)}.txt`;
  await file.setInputFiles({
    name: invalidName,
    mimeType: "text/plain",
    buffer: Buffer.from("Not an audio file."),
  });
  await add.click();
  const refusal = adding.getByRole("alert");
  await expect(refusal).toContainText(invalidName);
  await expect(file).toBeInViewport({ ratio: 1 });
  await expect(add).toBeInViewport({ ratio: 1 });
  await expect(file).toHaveAccessibleDescription(await refusal.innerText());

  await file.setInputFiles(wavFile("side-b.wav", 3));
  await add.click();
  await expect(page.getByText("Added the file for “Side B”.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Side B", exact: true })).toBeEnabled();
});

const WIDTHS = [320, 390, 1280];

test("the add dialogs fit narrow screens and keep Add in reach in short windows", async ({
  page,
}) => {
  const sideways = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
  const dialogSideways = (name: string) =>
    page
      .getByRole("dialog", { name })
      .evaluate((dialog) => dialog.scrollWidth > dialog.clientWidth);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    const unreadable = await lookUp(page, "https://www.bilibili.com/video/BVbroken");
    await unreadable.getByText("Other ways to get the file").click();
    await unreadable.getByRole("button", { name: "Add another part" }).click();
    await expect(unreadable.getByRole("textbox", { name: "Title of part 2" })).toBeVisible();
    expect(await sideways(), `a video that can't be read, ${String(width)} wide`).toBe(false);
    expect(await dialogSideways("Add from Bilibili")).toBe(false);
    await page.setViewportSize({ width, height: 600 });
    await expect.soft(unreadable.getByRole("button", { name: "Add 2 songs" })).toBeInViewport({
      ratio: 1,
      timeout: 1500,
    });
    await unreadable.getByRole("button", { name: "Close" }).click();

    await page.setViewportSize({ width, height: 800 });
    const read = await lookUp(page, "https://www.bilibili.com/video/BV17x411w7KC");
    await read.getByRole("checkbox", { name: "Edit titles and artists" }).check();
    await expect(read.getByRole("textbox", { name: "Title of part 3" })).toBeVisible();
    expect(await sideways(), `a video that was read, ${String(width)} wide`).toBe(false);
    expect(await dialogSideways("Add from Bilibili")).toBe(false);
    await page.setViewportSize({ width, height: 600 });
    await expect
      .soft(read.getByRole("button", { name: "Add 3 songs" }))
      .toBeInViewport({ ratio: 1, timeout: 1500 });
    await read.getByRole("button", { name: "Close" }).click();
  }

  const read = await lookUp(page, "https://www.bilibili.com/video/BV17x411w7KC");
  await read.getByRole("checkbox", { name: "Edit titles and artists" }).check();
  await read.getByRole("button", { name: "Add 3 songs" }).click();
  await expect(page.getByText("Added 3 songs. They are downloading.")).toBeVisible();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    await page.getByRole("button", { name: "More actions for Mixtape 1" }).click();
    await page.getByRole("menuitem", { name: "Add the file yourself…" }).click();
    const adding = page.getByRole("dialog", { name: "Add the file for “Mixtape 1”" });
    await expect(adding.getByText("yt-dlp --proxy").first()).toBeVisible();
    expect(await sideways(), `adding a file, ${String(width)} wide`).toBe(false);
    expect(await dialogSideways("Add the file for “Mixtape 1”")).toBe(false);
    await page.setViewportSize({ width, height: 600 });
    await adding.getByLabel("File").setInputFiles(wavFile("mixtape.wav", 3));
    const add = adding.getByRole("button", { name: "Add", exact: true });
    await expect(add).toHaveAccessibleDescription(
      "Adding a file replaces any existing file and stops its download.",
    );
    await expect.soft(add).toBeInViewport({
      ratio: 1,
      timeout: 1500,
    });
    await expect(
      adding.getByText("Adding a file replaces any existing file and stops its download."),
    ).toBeInViewport({ ratio: 1 });
    await adding.getByRole("button", { name: "Close" }).click();
  }
});
