import { type Locator, type Page, expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.route(
    (url) => url.origin !== "http://127.0.0.1:4498",
    (route) => route.abort(),
  );
  await page.goto("/queue-windowing.html");
  await expect(page.getByRole("button", { name: "Reading mode", exact: true })).toBeVisible();
});

async function firstVisible(page: Page) {
  return page.locator("#queue").evaluate((pane) => {
    const top = pane.getBoundingClientRect().top;
    const row = [...pane.querySelectorAll<HTMLElement>("ol > li")].find(
      (row) => row.getBoundingClientRect().bottom > top + 1,
    );
    if (!row?.dataset.queueRow) throw new Error("No visible row");
    return { key: row.dataset.queueRow, offset: row.getBoundingClientRect().top - top };
  });
}

async function settleScroll(page: Page, top: number) {
  await page.locator("#queue").evaluate((pane, offset) => {
    pane.scrollTop = offset;
  }, top);
  await page.waitForTimeout(150);
}

test("bounds mounted rows and restores the complete queue without changing its data", async ({
  page,
}) => {
  const queue = page.getByTestId("queue");
  const before = await queue.textContent();
  const rows = page.locator("#queue ol > li");
  const toggle = page.getByRole("button", { name: "Reading mode", exact: true });
  await expect.poll(() => rows.count()).toBeLessThan(30);
  await expect(page.getByRole("button", { name: "Play Song 0002 now" })).toBeVisible();

  await toggle.press("Enter");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(500);
  expect(await queue.textContent()).toBe(before);
  await toggle.press("Enter");

  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => rows.count()).toBeLessThan(30);
  expect(await queue.textContent()).toBe(before);
});

test("tabs through unmounted intervals instead of jumping to the last row", async ({ page }) => {
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  for (let id = 2; id <= 45; id++) {
    const title = `Song ${String(id).padStart(4, "0")}`;
    if (id === 21) {
      await expect(
        page.getByRole("button", { name: "Hide the songs of Group of ten" }),
      ).toBeFocused();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
    }
    await expect(page.getByRole("button", { name: `Reorder ${title}`, exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: `Play ${title} now`, exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: `Up next actions for ${title}`, exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
  }
  await expect(page.getByRole("button", { name: "Reorder Song 0046", exact: true })).toBeFocused();
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(35);
});

test("keyboard dragging crosses the initial window and commits only once", async ({ page }) => {
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Picked up Song 0002.", { exact: true })).toBeAttached();
  await expect(page.getByRole("button", { name: "Reading mode", exact: true })).toBeDisabled();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  for (let index = 0; index < 35; index++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(50);
  }
  await page.keyboard.press("Space");

  await expect(page.getByTestId("moves")).toHaveText("1");
  await expect(page.getByTestId("action")).toHaveText("move:entry:2:35");
  await expect(page.getByRole("button", { name: "Reorder Song 0002", exact: true })).toBeFocused();
});

test("Shift+Tab crosses gaps and Tab exits only at the actual end", async ({ page }) => {
  await settleScroll(page, 12_000);
  const first = await firstVisible(page);
  const row = page.locator(`[data-queue-row="${first.key}"]`);
  await row.locator("button").first().focus();
  const key = Number(first.key.split(":")[1]);
  for (let offset = 1; offset <= 15; offset++) {
    await page.keyboard.press("Shift+Tab");
    await expect(
      page.getByRole("button", {
        name: `Up next actions for Song ${String(key - offset).padStart(4, "0")}`,
        exact: true,
      }),
    ).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
  }
  await page.getByRole("button", { name: "Up next actions for Song 0500", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#after")).toBeFocused();
});

test("keeps an open menu attached while scrolling and drops its pin on dismissal", async ({
  page,
}) => {
  const trigger = page.getByRole("button", {
    name: "Up next actions for Song 0002",
    exact: true,
  });
  await trigger.click();
  await expect(page.getByRole("menu")).toBeVisible();

  await settleScroll(page, 12_000);
  await expect(trigger).toBeAttached();
  await expect(page.getByRole("menu")).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.locator("#after").focus();
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(30);
});

test("restores focus after moving a row to the unmounted end", async ({ page }) => {
  await page.getByRole("button", { name: "Up next actions for Song 0002", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to end", exact: true }).click();

  await expect(page.getByTestId("moves")).toHaveText("1");
  await expect(
    page.getByRole("button", { name: "Up next actions for Song 0002", exact: true }),
  ).toBeFocused();
  await page.locator("#after").focus();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("button", { name: "Next", exact: true })).toBeFocused();
});

test("preserves a visible row across Next, fallback mode, and larger text", async ({ page }) => {
  await settleScroll(page, 10_000);
  const anchor = await firstVisible(page);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  const afterNext = await firstVisible(page);
  expect(afterNext.key).toBe(anchor.key);
  expect(Math.abs(afterNext.offset - anchor.offset)).toBeLessThan(3);

  // Programmatic activation avoids scrolling the top-of-panel toggle into view.
  const toggle = page.getByRole("button", { name: "Reading mode", exact: true });
  await toggle.evaluate((button) => {
    (button as HTMLButtonElement).click();
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const afterAll = await firstVisible(page);
  expect(afterAll.key).toBe(anchor.key);
  expect(Math.abs(afterAll.offset - anchor.offset)).toBeLessThan(3);
  await toggle.evaluate((button) => {
    (button as HTMLButtonElement).click();
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Change text size" }).click();
  await page.waitForTimeout(200);
  const afterText = await firstVisible(page);
  expect(afterText.key).toBe(anchor.key);
  expect(Math.abs(afterText.offset - anchor.offset)).toBeLessThan(3);
});

test("a queue mutation makes an active drag inert without leaking a stale move", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Picked up Song 0002.", { exact: true })).toBeAttached();
  // Advance after pickup without a pointer event canceling the move first.
  await page.getByRole("button", { name: "Next", exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
  });
  await expect(page.getByTestId("current")).toHaveText("entry:2");
  await expect(page.locator(".queue-drag-preview")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("moves")).toHaveText("0");
  await expect(page.getByText("Song 0002 stays where it was.", { exact: true })).toBeAttached();
  await page.getByRole("button", { name: "Reorder Song 0003", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Picked up Song 0003.", { exact: true })).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("moves")).toHaveText("0");
});

test("rapid keyboard steps respect reduced motion without skipping to pinned endpoints", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText("Picked up Song 0002.", { exact: true })).toBeAttached();
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:entry:2:40");
  await expect(page.getByTestId("moves")).toHaveText("1");
});

test("rapid reverse keys and immediate drop use the latest logical destination", async ({
  page,
}) => {
  const source = page.getByRole("button", { name: "Reorder Song 0002", exact: true });
  await source.focus();
  const original = await page.getByTestId("queue").textContent();
  await page.keyboard.press("Space");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  for (let index = 0; index < 35; index++) await page.keyboard.press("ArrowDown");
  for (let index = 0; index < 13; index++) await page.keyboard.press("ArrowUp");
  expect(await page.getByTestId("queue").textContent()).toBe(original);
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("action")).toHaveText("move:entry:2:22");
  await expect(page.getByTestId("moves")).toHaveText("1");
  await expect(source).toBeFocused();
  await expect(page.getByText("Song 0002 plays at place 23.", { exact: true })).toHaveCount(1);
  await expect
    .poll(() =>
      page.locator("#queue").evaluate((pane) => {
        const bounds = pane.getBoundingClientRect();
        const source = pane.querySelector('[data-queue-row="entry:2"]');
        if (!source) return false;
        const box = source.getBoundingClientRect();
        return box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
      }),
    )
    .toBe(true);
});

test("holding the pickup key does not drop and boundaries discard excess direction keys", async ({
  page,
}) => {
  const source = page.getByRole("button", { name: "Reorder Song 0002", exact: true });
  await source.focus();
  await page.keyboard.down("Space");
  await page.keyboard.down("Space");
  await expect(source).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.up("Space");
  for (let index = 0; index < 12; index++) await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:entry:2:1");
  await expect(page.getByTestId("moves")).toHaveText("1");
  await source.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("moves")).toHaveText("1");
});

test("clamps at the far boundary and reverses immediately", async ({ page }) => {
  await page.getByRole("button", { name: "Reorder Song 0500", exact: true }).focus();
  await page.keyboard.press("Enter");
  for (let index = 0; index < 8; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:entry:500:497");
  await expect(page.getByRole("button", { name: "Reorder Song 0500", exact: true })).toBeFocused();
});

test("Escape cancels without propagating to the enclosing page and restores the source", async ({
  page,
}) => {
  await page.evaluate(() => {
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") document.body.dataset.escapeReceived = "true";
    });
  });
  const source = page.getByRole("button", { name: "Reorder Song 0002", exact: true });
  await source.focus();
  const original = await page.getByTestId("queue").textContent();
  await page.keyboard.press("Space");
  for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");

  await expect(source).toBeFocused();
  await expect(page.getByTestId("moves")).toHaveText("0");
  expect(await page.getByTestId("queue").textContent()).toBe(original);
  expect(await page.locator("body").getAttribute("data-escape-received")).toBeNull();
  await expect(page.getByRole("button", { name: "Reading mode", exact: true })).toBeEnabled();
});

for (const key of ["Tab", "Shift+Tab"]) {
  test(`${key} cancels keyboard movement and continues native focus navigation`, async ({
    page,
  }) => {
    const source = page.getByRole("button", { name: "Reorder Song 0002", exact: true });
    await source.focus();
    await page.keyboard.press("Space");
    for (let index = 0; index < 20; index++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press(key);

    await expect(page.getByTestId("moves")).toHaveText("0");
    await expect(source).not.toBeFocused();
    await expect(
      page.getByRole("button", {
        name: key === "Tab" ? "Play Song 0002 now" : "Reading mode",
        exact: true,
      }),
    ).toBeFocused();
  });
}

test("keyboard moves across a folded group use full queue positions", async ({ page }) => {
  await settleScroll(page, 1000);
  await page.getByRole("button", { name: "Hide the songs of Group of ten" }).click();
  await page.getByRole("button", { name: "Reorder Song 0020", exact: true }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByText("Song 0020 would play at place 30.", { exact: true })).toBeAttached();
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:entry:20:29");
  await expect(page.getByTestId("moves")).toHaveText("1");
  await expect(page.getByRole("button", { name: "Reorder Song 0020", exact: true })).toBeFocused();
});

test("pointer interaction cancels keyboard movement before opening the source menu", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.getByRole("button", { name: "Up next actions for Song 0002", exact: true }).click();

  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByTestId("moves")).toHaveText("0");
  await expect(page.locator("[data-keyboard-source]")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("title and menu keyboard activation remain separate from dragging", async ({ page }) => {
  await page.getByRole("button", { name: "Up next actions for Song 0002", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.locator("[data-keyboard-source]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Up next actions for Song 0002", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Play Song 0002 now", exact: true }).focus();
  await page.keyboard.press("Space");

  await expect(page.getByTestId("current")).toHaveText("entry:2");
  await expect(page.getByTestId("moves")).toHaveText("0");
});

test("Reading mode keeps the same logical keyboard behavior", async ({ page }) => {
  await page.getByRole("button", { name: "Reading mode", exact: true }).click();
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:entry:2:40");
  await expect(page.getByRole("button", { name: "Reorder Song 0002", exact: true })).toBeFocused();
  await expect(page.locator("#queue ol > li")).toHaveCount(500);
});

test("Shift+Tab cancellation keeps the logical predecessor after scrolling", async ({ page }) => {
  await settleScroll(page, 3000);
  const source = page.getByRole("button", { name: "Reorder Song 0050", exact: true });
  await source.focus();
  await page.keyboard.press("Space");
  for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("button", { name: "Up next actions for Song 0049", exact: true }),
  ).toHaveCount(1);
  await page.keyboard.press("Shift+Tab");

  await expect(
    page.getByRole("button", { name: "Up next actions for Song 0049", exact: true }),
  ).toBeFocused();
  await expect(page.getByTestId("moves")).toHaveText("0");
});

test("focusing another control cancels keyboard movement without intercepting its activation", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Reorder Song 0002", exact: true }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.getByRole("button", { name: "Play Song 0003 now", exact: true }).focus();
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("current")).toHaveText("entry:3");
  await expect(page.getByTestId("moves")).toHaveText("0");
  await expect(page.locator("[data-keyboard-source]")).toHaveCount(0);
});

test("a consumed focus request does not keep the old source mounted", async ({ page }) => {
  await settleScroll(page, 3000);
  await page.getByRole("button", { name: "Reorder Song 0050", exact: true }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Reorder Song 0050", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Reorder Song 0051", exact: true }).focus();
  await settleScroll(page, 15_000);

  await expect(page.getByRole("button", { name: "Reorder Song 0050", exact: true })).toHaveCount(0);
});

async function dragNearBottom(page: Page, handle: Locator, touch: boolean) {
  const bounds = await handle.boundingBox();
  const pane = await page.locator("#queue").boundingBox();
  if (!bounds || !pane) throw new Error("Missing drag geometry");
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const to = pane.y + pane.height - 14;
  const session = await page.context().newCDPSession(page);
  if (touch) {
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await expect(page.locator(".queue-drag-preview")).toBeVisible();
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: to }],
    });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, to, { steps: 15 });
  }
  await expect
    .poll(() => page.locator("#queue").evaluate((pane) => pane.scrollTop))
    .toBeGreaterThan(900);
  if (touch) await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  else await page.mouse.up();
  await session.detach();
}

for (const touch of [false, true]) {
  test(`scrolls beyond the initial window while ${touch ? "touch" : "mouse"} dragging`, async ({
    page,
  }) => {
    if (touch) await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: touch ? "dark" : "light" });
    await dragNearBottom(
      page,
      page.getByRole("button", { name: "Reorder Song 0002", exact: true }),
      touch,
    );

    await expect(page.getByTestId("moves")).toHaveText("1");
    const action = await page.getByTestId("action").textContent();
    expect(Number(action?.split(":").at(-1))).toBeGreaterThan(12);
    await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(35);
  });
}

test("a 7000-song queue stays bounded before and after a far selection", async ({ page }) => {
  await page.goto("/queue-windowing.html?count=7000");
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(30);
  await settleScroll(page, 200_000);
  const row = await firstVisible(page);
  await page.locator(`[data-queue-row="${row.key}"] .entry-title`).click();

  await expect(page.getByTestId("current")).toHaveText(row.key);
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(30);
});
test("a far visible song keeps its exact key when clicked", async ({ page }) => {
  await settleScroll(page, 12_000);
  const titles = page.locator("#queue .queue-window .entry-title");
  const visible = await titles.evaluateAll((buttons) => {
    const pane = document.querySelector("#queue");
    if (!pane) throw new Error("Missing queue");
    const box = pane.getBoundingClientRect();
    return buttons.find((button) => {
      const row = button.getBoundingClientRect();
      return row.top > box.top && row.bottom < box.bottom;
    })?.textContent;
  });
  expect(visible).toBeTruthy();
  if (!visible) throw new Error("No visible title");
  await page.getByRole("button", { name: `Play ${visible} now`, exact: true }).click();

  await expect(page.getByTestId("current")).toHaveText(`entry:${String(Number(visible.slice(5)))}`);
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(30);
});
