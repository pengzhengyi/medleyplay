import { expect, test } from "@playwright/test";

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
  const views = page.getByRole("navigation", { name: "Downloads views" });
  await expect(views.getByRole("link", { name: "Saved" })).toHaveAttribute("aria-current", "page");
  await views.getByRole("link", { name: "Activity" }).click();
  const filter = page.getByRole("searchbox", { name: "Filter downloads" });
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
  await page.goBack();
  await expect(views.getByRole("link", { name: "Saved" })).toHaveAttribute("aria-current", "page");
  await page.goForward();
  await expect(views.getByRole("link", { name: "Activity" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});
