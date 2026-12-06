import { expect, test } from "@playwright/test";
import type { Track } from "../src/api";

for (const width of [390, 1280]) {
  test(`a Downloading row keeps its progress and keyboard menu visible at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
    const response = await page.request.get("/api/tracks");
    const tracks = (await response.json()) as readonly { id: number; title: string }[];
    const track = tracks.find(({ title }) => title === "Alpha");
    if (track === undefined) throw new Error("The test Library does not have Alpha.");
    await page.route("**/api/downloads", (route) =>
      route.fulfill({
        json: [
          {
            track_id: track.id,
            job: {
              id: 501,
              requested_by: 1,
              state: "running",
              progress: { message: "Joining part 3 (3/5)", fraction: 0.6 },
              waits_for_online: false,
            },
          },
        ],
      }),
    );
    await page.goto("/#/downloads");
    const downloading = page.getByRole("region", { name: "Downloading" });
    const actions = downloading.getByRole("button", { name: "Download actions for Alpha" });
    const storage = page.getByRole("link", { name: "Inspect storage" });

    await expect(storage).toBeInViewport({ ratio: 1 });
    if (width === 390) await expect(storage.getByText("Inspect storage")).toBeHidden();
    else await expect(storage.getByText("Inspect storage")).toBeVisible();
    await expect(downloading.getByRole("progressbar", { name: "Alpha" })).toHaveAttribute(
      "value",
      "0.6",
    );
    await expect(actions).toBeInViewport({ ratio: 1 });
    await actions.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Cancel download" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(actions).toBeFocused();
  });
}

test("on a phone, Back from download details restores the activity filter and its focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.request.get("/api/tracks");
  const tracks = (await response.json()) as readonly { id: number; title: string }[];
  const track = tracks.find(({ title }) => title === "Alpha");
  if (track === undefined) throw new Error("The test Library does not have Alpha.");
  await page.route("**/api/downloads", (route) =>
    route.fulfill({
      json: [
        {
          track_id: track.id,
          job: {
            id: 501,
            requested_by: 1,
            state: "queued",
            progress: null,
            waits_for_online: false,
          },
        },
      ],
    }),
  );
  await page.route("**/api/downloads/501/diagnostics", (route) =>
    route.fulfill({
      json: {
        version: 1,
        job_id: 501,
        state: "queued",
        has_saved_audio: false,
        attempts: 0,
        max_attempts: 3,
        waits_for_online: false,
        retry_at: null,
        hold: null,
        reason: null,
        http_status: null,
        events: [],
      },
    }),
  );
  await page.goto("/#/downloaded");
  const views = page.getByRole("navigation", { name: "Downloads shortcuts" });
  const savedHeading = page.getByRole("heading", { name: "Downloaded", exact: true });
  const activeHeading = page.getByRole("heading", { name: "Downloading", exact: true });
  await expect(savedHeading).toBeFocused();
  await views.getByRole("link", { name: "Downloading" }).click();
  await expect(activeHeading).toBeFocused();
  const filter = page.getByRole("searchbox", { name: "Filter activity" });
  await filter.fill("Alpha");
  const opener = page.getByRole("button", { name: "Download details for Alpha" });
  await opener.press("Enter");
  const inspector = page.getByRole("region", { name: "Download details" });
  await expect(inspector.getByRole("heading")).toBeFocused();
  await expect(filter).toBeHidden();
  await expect(inspector.getByText("Job 501")).toBeVisible();

  await inspector.getByRole("button", { name: "Back to activity" }).press("Enter");

  await expect(filter).toHaveValue("Alpha");
  await expect(opener).toBeFocused();

  await opener.press("Enter");
  const attention = page.getByRole("heading", { name: "Action needed" });
  await views.getByRole("link", { name: "Action needed" }).click();
  await expect(inspector).toHaveCount(0);
  await expect(attention).toBeFocused();
  const shortcuts = await views.boundingBox();
  const heading = await attention.boundingBox();
  if (shortcuts === null || heading === null) throw new Error("Expected visible section controls.");
  expect(heading.y).toBeGreaterThanOrEqual(shortcuts.y + shortcuts.height);
  await expect(filter).toHaveValue("Alpha");

  await page.goBack();
  await expect(activeHeading).toBeFocused();
  await page.goBack();
  await expect(savedHeading).toBeFocused();
  await page.goForward();
  await expect(activeHeading).toBeFocused();
});

test("the Downloaded table renders its first rows when downloads arrive below a long activity list", async ({
  page,
}) => {
  const response = await page.request.get("/api/tracks");
  const [fixture] = (await response.json()) as readonly Track[];
  if (fixture === undefined) throw new Error("Expected at least one track in the fixture Library.");
  let finished = false;
  await page.route("**/api/tracks", (route) =>
    route.fulfill({
      json: [
        { ...fixture, downloaded: false },
        ...Array.from({ length: 40 }, (_, index): Track => ({
          ...fixture,
          id: 10_000 + index,
          title: `Saved song ${String(index + 1)}`,
          downloaded: finished,
        })),
      ],
    }),
  );
  await page.route("**/api/downloads", (route) =>
    route.fulfill({
      json: Array.from({ length: 40 }, (_, index) => ({
        track_id: fixture.id,
        job: {
          id: 600 + index,
          requested_by: 1,
          state: "queued",
          progress: null,
          waits_for_online: false,
        },
      })),
    }),
  );
  await page.goto("/#/downloads");
  const saved = page.getByRole("region", { name: "Downloaded" });
  await expect(saved.getByText("Nothing is downloaded yet.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Downloading" }).getByRole("listitem")).toHaveCount(
    40,
  );

  finished = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(saved.getByRole("table")).toBeVisible();
  await page.getByRole("link", { name: "Downloaded", exact: true }).click();

  await expect(saved.getByRole("button", { name: "Saved song 1", exact: true })).toBeInViewport();
});
