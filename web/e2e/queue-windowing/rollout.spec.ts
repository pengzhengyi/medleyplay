import { type Locator, type Page, expect, test } from "@playwright/test";
import type { Queue } from "../../src/player/queue";
import { chooseListDisplay, displayTrigger } from "../list-display";

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    throw error;
  });
  await page.route(
    (url) => url.origin !== "http://127.0.0.1:4498",
    (route) => route.abort(),
  );
  await page.goto("/queue-windowing.html");
  await expect(displayTrigger(page)).toBeVisible();
});

async function scrollTo(queue: Locator, offset: number) {
  await queue.evaluate((pane, top) => {
    pane.scrollTop = top;
  }, offset);
  await expect.poll(() => queue.locator("ol > li").count()).toBeGreaterThan(0);
  await queue.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function anchorOf(queue: Locator) {
  return queue.evaluate((pane) => {
    const header = pane.querySelector("header");
    const top =
      header && getComputedStyle(header).position === "sticky"
        ? header.getBoundingClientRect().bottom
        : pane.getBoundingClientRect().top;
    const row = [...pane.querySelectorAll<HTMLElement>("ol > li")].find(
      (row) => row.getBoundingClientRect().bottom > top + 1,
    );
    if (!row?.dataset.queueRow) throw new Error("Missing visible queue row");
    return { key: row.dataset.queueRow, offset: row.getBoundingClientRect().top - top };
  });
}

test("sticky queue headers leave keyboard destinations and restored anchors visible", async ({
  page,
}) => {
  const queue = page.locator("#queue");
  await queue.locator("header").evaluate((header) => {
    Object.assign(header.style, {
      position: "sticky",
      top: "0",
      zIndex: "1",
      background: "var(--surface)",
    });
    window.dispatchEvent(new Event("resize"));
  });
  await scrollTo(queue, 1150);
  const fold = queue.getByRole("button", { name: "Hide the songs of Group of ten" });
  await fold.focus();
  await scrollTo(queue, 3000);
  const before = await anchorOf(queue);
  await clickWithoutFocus(fold);
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  await expect
    .poll(async () => Math.abs((await anchorOf(queue)).offset - before.offset))
    .toBeLessThan(3);
  await clickWithoutFocus(page.getByRole("button", { name: "Next", exact: true }));
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  await expect
    .poll(async () => Math.abs((await anchorOf(queue)).offset - before.offset))
    .toBeLessThan(3);
  await page.getByRole("button", { name: "Change text size", exact: true }).click();
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  await expect
    .poll(async () => Math.abs((await anchorOf(queue)).offset - before.offset))
    .toBeLessThan(3);
  const toggle = displayTrigger(queue);
  for (const mode of ["All", "Partial"] as const) {
    await chooseListDisplay(page, toggle, mode, "without-scroll");
    await expect(displayTrigger(queue, mode)).toBeAttached();
    await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
    await expect
      .poll(async () => Math.abs((await anchorOf(queue)).offset - before.offset))
      .toBeLessThan(3);
  }
  const source = queue.locator(`[data-queue-row="${before.key}"] .handle`);
  await source.focus();
  await page.keyboard.press("Space");
  for (let step = 0; step < 10; step++) await page.keyboard.press("ArrowUp");
  await expect
    .poll(async () => {
      const target = await queue.locator("[data-keyboard-target]").boundingBox();
      const header = await queue.locator("header").boundingBox();
      return target && header ? target.y - (header.y + header.height) : -1000;
    })
    .toBeGreaterThanOrEqual(-1);
  await page.keyboard.press("Escape");
  await expect(source).toBeFocused();
  await expect
    .poll(async () => {
      const control = await source.boundingBox();
      const header = await queue.locator("header").boundingBox();
      return control && header ? control.y - (header.y + header.height) : -1000;
    })
    .toBeGreaterThanOrEqual(-1);
  await page.keyboard.press("Shift+Tab");
  await expect
    .poll(() =>
      queue.evaluate((pane) => {
        const header = pane.querySelector("header");
        return header && document.activeElement instanceof HTMLElement
          ? document.activeElement.getBoundingClientRect().top -
              header.getBoundingClientRect().bottom
          : -1000;
      }),
    )
    .toBeGreaterThanOrEqual(-1);
  await queue.locator("header").evaluate((header) => {
    header.style.position = "static";
    window.dispatchEvent(new Event("resize"));
  });
  await expect(queue).toHaveCSS("scroll-padding-block-start", "0px");
});

test("Display: All records sticky-header anchors after scrolling without a resize", async ({
  page,
}) => {
  const queue = page.locator("#queue");
  await queue.locator("header").evaluate((header) => {
    Object.assign(header.style, { position: "sticky", top: "0" });
    window.dispatchEvent(new Event("resize"));
  });
  const toggle = displayTrigger(queue);
  await chooseListDisplay(page, toggle, "All");
  await expect(displayTrigger(queue, "All")).toBeVisible();
  await scrollTo(queue, 3000);
  const before = await anchorOf(queue);

  await clickWithoutFocus(page.getByRole("button", { name: "Next", exact: true }));

  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  await expect
    .poll(async () => Math.abs((await anchorOf(queue)).offset - before.offset))
    .toBeLessThan(3);
  await chooseListDisplay(page, toggle, "Partial", "without-scroll");
  await expect(displayTrigger(queue, "Partial")).toBeAttached();
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
});

test("minimizing a windowed queue preserves fallback mode and compact menu actions", async ({
  page,
}) => {
  await page.goto("/queue-windowing.html?resize=1");
  const queue = page.locator("#queue");
  await queue.getByRole("button", { name: "Minimize queue", exact: true }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await queue.getByRole("button", { name: "Up next actions for Song 0002", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to end", exact: true }).click();
  await expect(page.getByTestId("action")).toHaveText("move:entry:2:498");
  await expect(queue.getByRole("combobox", { name: "Up next or History" })).toBeFocused();
  await queue.getByRole("button", { name: "Expand queue", exact: true }).click();
  await expect.poll(() => queue.getByRole("listitem").count()).toBeLessThan(40);
  await expect(queue.getByRole("button", { name: "Minimize queue", exact: true })).toBeFocused();
  await chooseListDisplay(page, displayTrigger(queue), "All");
  await expect(queue.getByRole("listitem")).toHaveCount(500);
  await queue.getByRole("button", { name: "Minimize queue", exact: true }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await queue.getByRole("button", { name: "Expand queue", exact: true }).click();
  await expect(displayTrigger(queue, "All")).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(500);
});

test("a narrow expanded queue switches to a selector without collapsing its contents", async ({
  page,
}) => {
  await page.route("**/api/me/preferences", (route) =>
    route.fulfill({ json: { history_length: 50, revision: 1 } }),
  );
  await page.route("**/api/plays?limit=50", (route) => route.fulfill({ json: [] }));
  await page.goto("/queue-windowing.html?resize=1");
  const queue = page.locator("#queue");
  const select = queue.getByRole("combobox", { name: "Up next or History" });
  const firstTab = queue.getByRole("tab", { name: "Up next" });
  await firstTab.focus();

  await page.setViewportSize({ width: 390, height: 900 });

  await expect(select).toBeFocused();
  await expect(select).toHaveValue("queue");
  await expect(queue.getByRole("tablist")).toHaveCount(0);
  const toggle = displayTrigger(queue);
  await expect(toggle).toBeVisible();
  const panel = await queue.boundingBox();
  const button = await toggle.boundingBox();
  const count = await queue.locator(".queue-length").boundingBox();
  if (!panel || !button || !count) throw new Error("Missing queue summary");
  expect(button.x + button.width).toBeLessThanOrEqual(panel.x + panel.width);
  expect(button.x).toBeGreaterThanOrEqual(count.x + count.width);
  expect(button.y).toBeLessThan(count.y + count.height);
  expect(button.y + button.height).toBeGreaterThan(count.y);
  const aligned = await queue.locator("header").evaluate((header) => {
    const selectBox = header.querySelector("select")?.getBoundingClientRect();
    const next = header.querySelector(".queue-actions")?.getBoundingClientRect();
    return (
      selectBox !== undefined &&
      next !== undefined &&
      selectBox.right <= next.left &&
      Math.abs(selectBox.top + selectBox.height / 2 - (next.top + next.height / 2)) < 1
    );
  });
  expect(aligned).toBe(true);

  await select.selectOption("history");
  await expect(select).toHaveValue("history");
  await expect(queue.getByText("Nothing played yet.")).toBeVisible();
  await expect(queue.getByRole("tabpanel")).toHaveCount(0);

  await page.setViewportSize({ width: 1280, height: 900 });

  await expect(queue.getByRole("tab", { name: "History" })).toBeFocused();
  await expect(queue.getByRole("tabpanel", { name: "History" })).toBeVisible();
  await expect(select).toHaveCount(0);
});

test.describe("the queue on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 800 } });

  test("keeps touch targets on the summary row and moves album folding into More", async ({
    page,
  }) => {
    await page.goto("/queue-windowing.html?resize=1");
    const queue = page.locator("#queue");
    const more = queue.getByRole("button", { name: "More queue actions" });
    const display = displayTrigger(queue);
    const timer = queue.getByRole("button", { name: "Sleep timer" });
    await queue.evaluate((panel) => {
      panel.style.width = "calc(100vw - 1rem)";
    });
    await expect(queue.getByRole("combobox", { name: "Up next or History" })).toBeVisible();
    await expect(queue.getByRole("button", { name: "Collapse all" })).toHaveCount(0);
    const boxes = await Promise.all([
      timer.boundingBox(),
      display.boundingBox(),
      more.boundingBox(),
    ]);
    expect(boxes.every((box) => box !== null && box.width >= 44 && box.height >= 44)).toBe(true);
    expect(boxes[0]?.y).toBeCloseTo(boxes[2]?.y ?? NaN, 0);
    await more.tap();
    await page.getByRole("menuitem", { name: "Collapse all" }).tap();
    await expect(more).toBeFocused();
    await more.tap();
    await expect(page.getByRole("menuitem", { name: "Expand all" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 390, height: 800 });
    const fold = queue.getByRole("button", { name: "Expand all" });
    await fold.focus();
    await page.setViewportSize({ width: 320, height: 800 });
    await expect(fold).toHaveCount(0);
    await expect(more).toBeFocused();
  });

  test("keeps the localized expanded selector and actions reachable with enlarged text", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("medleyplay.language", "zh-Hans");
    });
    await page.goto("/queue-windowing.html?resize=1");
    const queue = page.locator("#queue");
    await queue.evaluate((panel) => {
      document.documentElement.style.fontSize = "24px";
      panel.style.width = "calc(100vw - 1rem)";
    });

    const select = queue.getByRole("combobox", { name: "选择接下来播放或历史记录" });
    const toggle = queue.getByRole("button", { name: "显示：部分", exact: true });
    await expect(select).toHaveValue("queue");
    await expect(queue.getByRole("button", { name: "最小化队列" })).toBeInViewport();
    await expect(toggle).toBeVisible();
    expect((await toggle.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(44);
    await toggle.tap();
    await expect(page.getByRole("menuitemradio", { name: "部分", exact: true })).toBeChecked();
    await expect(page.getByRole("menu")).toContainText("完整列表");
    await expect(toggle).toBeVisible();
    await page.getByRole("menuitemradio", { name: "全部", exact: true }).tap();
    await expect(queue.getByRole("button", { name: "显示：全部", exact: true })).toBeFocused();
    await expect(queue.getByRole("listitem")).toHaveCount(500);
    await expect.poll(async () => (await select.boundingBox())?.width ?? 0).toBeGreaterThan(140);
    await expect
      .poll(() => queue.locator("header").evaluate((head) => head.scrollWidth - head.clientWidth))
      .toBeLessThanOrEqual(1);
  });
});

async function clickWithoutFocus(control: Locator) {
  await control.evaluate((element) => {
    (element as HTMLButtonElement).click();
  });
}

async function openModalQueue(page: Page) {
  await page.getByRole("button", { name: "Open Now Playing", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Now Playing" });
  await expect(dialog).toBeVisible();
  const queue = dialog.locator("#now-playing-queue");
  await expect(displayTrigger(queue)).toBeVisible();
  return { dialog, queue };
}

test("real Now Playing scopes menus, keyboard movement, and Escape with both panels mounted", async ({
  page,
}) => {
  const { dialog, queue } = await openModalQueue(page);
  await expect(page.locator("#queue")).toBeAttached();
  await expect(queue).toHaveCSS("backdrop-filter", "blur(24px)");
  const source = queue.getByRole("button", { name: "Reorder Song 0002", exact: true });
  await source.focus();
  await page.keyboard.press("Space");
  for (let index = 0; index < 40; index++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");

  await expect(dialog).toBeVisible();
  await expect(queue).toBeVisible();
  await expect(source).toBeFocused();
  await expect(page.locator("#queue [aria-pressed=true]")).toHaveCount(0);
  await queue.getByRole("button", { name: "Up next actions for Song 0002", exact: true }).click();
  const menu = dialog.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Move to end" }).click();
  await expect(
    queue.getByRole("button", { name: "Up next actions for Song 0002", exact: true }),
  ).toBeFocused();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("moves")).toHaveText("1");
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(40);
  await expect.poll(() => queue.locator("ol > li").count()).toBeLessThan(40);
});

test("the pointer overlay uses viewport coordinates inside the real modal portal", async ({
  page,
}) => {
  const { dialog, queue } = await openModalQueue(page);
  const source = queue.getByRole("button", { name: "Reorder Song 0002", exact: true });
  const box = await source.boundingBox();
  if (!box) throw new Error("Missing modal drag source");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 30, { steps: 5 });
  const overlay = dialog.locator(".queue-drag-preview");
  await expect(overlay).toBeVisible();
  const preview = await overlay.boundingBox();
  const pane = await queue.boundingBox();
  if (!preview || !pane) throw new Error("Missing overlay geometry");
  expect(preview.x).toBeGreaterThanOrEqual(pane.x - 3);
  expect(preview.x + preview.width).toBeLessThanOrEqual(pane.x + pane.width + 3);
  expect(preview.y).toBeGreaterThanOrEqual(pane.y - 3);
  expect(preview.y + preview.height).toBeLessThanOrEqual(pane.y + pane.height + 3);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect(overlay).toHaveCount(0);
  await expect(page.getByTestId("moves")).toHaveText("0");
});

test("closing and reopening the modal queue preserves songs and resets only its display choice", async ({
  page,
}) => {
  const { dialog, queue } = await openModalQueue(page);
  await chooseListDisplay(page, displayTrigger(queue), "All");
  await expect(queue.locator("ol > li")).toHaveCount(500);
  await expect.poll(() => page.locator("#queue ol > li").count()).toBeLessThan(40);
  const before = await page.getByTestId("queue").textContent();
  const close = queue.getByRole("button", { name: "Close Up next" });
  await close.press("Enter");
  await expect(queue).toHaveCount(0);
  await expect(page.getByTestId("queue")).toHaveText(before ?? "");
  await expect(dialog.getByRole("button", { name: "Up next", exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Up next", exact: true }).click();
  await expect(displayTrigger(dialog.locator("#now-playing-queue"), "Partial")).toBeVisible();
  await expect.poll(() => dialog.locator("#now-playing-queue ol > li").count()).toBeLessThan(40);
});

test("folding a group above the viewport preserves the visible entry and its offset", async ({
  page,
}) => {
  const queue = page.locator("#queue");
  await scrollTo(queue, 1150);
  await queue.getByRole("button", { name: "Hide the songs of Group of ten" }).focus();
  await scrollTo(queue, 10_000);
  const first = await anchorOf(queue);
  const scrollTop = await queue.evaluate((pane) => pane.scrollTop);
  await scrollTo(queue, scrollTop + first.offset + 12);
  const before = await anchorOf(queue);
  expect(before.key).toBe(first.key);
  await clickWithoutFocus(queue.getByRole("button", { name: "Hide the songs of Group of ten" }));
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  expect(Math.abs((await anchorOf(queue)).offset - before.offset)).toBeLessThan(3);
  await clickWithoutFocus(queue.getByRole("button", { name: "Show the songs of Group of ten" }));
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  expect(Math.abs((await anchorOf(queue)).offset - before.offset)).toBeLessThan(3);
});

test("folding the visible song's group keeps its heading in view instead of jumping to the top", async ({
  page,
}) => {
  const queue = page.locator("#queue");
  await scrollTo(queue, 1450);
  const before = await anchorOf(queue);
  expect(before.key).toMatch(/^entry:2[1-9]$/);
  await clickWithoutFocus(queue.getByRole("button", { name: "Hide the songs of Group of ten" }));

  await expect(
    queue.getByRole("button", { name: "Show the songs of Group of ten" }),
  ).toBeInViewport();
  await expect.poll(() => queue.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(500);
  await expect(page.getByTestId("moves")).toHaveText("0");
});

test("duplicate Track rows keep their exact entry identity through anchor changes and playback", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Duplicate song 50" }).click();
  const queue = page.locator("#queue");
  const duplicate = queue.locator('[data-queue-row="duplicate:50"]');
  await duplicate.locator(".handle").focus();
  await scrollTo(queue, await queue.evaluate((pane) => pane.scrollHeight));
  const before = await anchorOf(queue);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect.poll(async () => (await anchorOf(queue)).key).toBe(before.key);
  expect(Math.abs((await anchorOf(queue)).offset - before.offset)).toBeLessThan(3);
  await duplicate.locator(".entry-title").click();

  await expect(page.getByTestId("current")).toHaveText("duplicate:50");
  await expect(page.getByTestId("action")).toHaveText("play:duplicate:50");
});

test("removing the visible anchor preserves the next surviving row", async ({ page }) => {
  const queue = page.locator("#queue");
  await scrollTo(queue, 3000);
  const source = queue.locator('[data-queue-row="entry:50"]');
  await source.locator(".handle").focus();
  await queue.evaluate((pane) => {
    const source = pane.querySelector('[data-queue-row="entry:50"]');
    if (!source) throw new Error("Missing anchor row");
    pane.scrollTop += source.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  });
  await expect.poll(async () => (await anchorOf(queue)).key).toBe("entry:50");
  await page.getByRole("button", { name: "Remove song 50", exact: true }).click();

  await expect.poll(async () => (await anchorOf(queue)).key).toBe("entry:51");
  await expect.poll(() => queue.evaluate((pane) => pane.scrollTop)).toBeGreaterThan(500);
});

test("duplicate Tracks stay separate through menu and logical keyboard moves", async ({ page }) => {
  await page.getByRole("button", { name: "Duplicate song 50" }).click();
  const duplicate = page.locator('#queue [data-queue-row="duplicate:50"]');
  await duplicate.locator(".queue-more").click();
  await page.getByRole("menuitem", { name: "Move to top" }).click();
  await expect(page.getByTestId("action")).toHaveText("move:duplicate:50:0");
  await duplicate.locator(".handle").focus();
  await page.keyboard.press("Space");
  for (let step = 0; step < 30; step++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");

  await expect(page.getByTestId("action")).toHaveText("move:duplicate:50:30");
  const queue = JSON.parse((await page.getByTestId("queue").textContent()) ?? "null") as Queue;
  expect(queue.entries[31]?.key).toBe("duplicate:50");
  expect(
    queue.entries
      .filter((entry) => entry.trackId === 50)
      .map((entry) => entry.key)
      .sort(),
  ).toEqual(["duplicate:50", "entry:50"]);
  expect(new Set(queue.entries.map((entry) => entry.key)).size).toBe(queue.entries.length);
  expect(queue.position).toBe(0);
});

test("the full-list choice survives an empty queue without affecting another panel", async ({
  page,
}) => {
  const queue = page.locator("#queue");
  await chooseListDisplay(page, displayTrigger(queue), "All");
  await queue.getByRole("button", { name: "More queue actions" }).click();
  await page.getByRole("menuitem", { name: "Clear Up next" }).click();
  await expect(
    queue.getByText("Nothing queued. Add a Track from the list to play it later."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reset queue" }).click();

  await expect(displayTrigger(queue, "All")).toBeVisible();
  await expect(queue.locator("ol > li")).toHaveCount(500);
  const modal = await openModalQueue(page);
  await expect(displayTrigger(modal.queue, "Partial")).toBeVisible();
  await expect.poll(() => modal.queue.locator("ol > li").count()).toBeLessThan(40);
});

test("a panel at the top stays at zero after Next and a fold", async ({ page }) => {
  const queue = page.locator("#queue");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(queue).toHaveJSProperty("scrollTop", 0);
  await queue.getByRole("button", { name: "Collapse all", exact: true }).click();
  await expect(queue).toHaveJSProperty("scrollTop", 0);
});

async function trackGestureListeners(page: Page) {
  const session = await page.context().newCDPSession(page);
  const scripts = new Set<string>();
  session.on("Debugger.scriptParsed", (script: { url: string; scriptId: string }) => {
    if (script.url.startsWith("http://127.0.0.1:4498/assets/")) scripts.add(script.scriptId);
  });
  await session.send("Debugger.enable");
  expect(scripts.size).toBeGreaterThan(0);
  const snapshot = async () => {
    const found: string[] = [];
    for (const target of ["window", "document"]) {
      const remote = (await session.send("Runtime.evaluate", { expression: target })) as {
        result: { objectId: string };
      };
      const reply = (await session.send("DOMDebugger.getEventListeners", {
        objectId: remote.result.objectId,
      })) as {
        listeners: {
          type: string;
          useCapture: boolean;
          scriptId: string;
          lineNumber: number;
          columnNumber: number;
        }[];
      };
      for (const listener of reply.listeners) {
        if (scripts.has(listener.scriptId)) {
          found.push(
            `${target}:${listener.type}:${String(listener.useCapture)}:${listener.scriptId}:${String(listener.lineNumber)}:${String(listener.columnNumber)}`,
          );
        }
      }
      await session.send("Runtime.releaseObject", { objectId: remote.result.objectId });
    }
    return found.sort();
  };
  return { snapshot, close: () => session.detach() };
}

for (const touch of [false, true]) {
  test(`${touch ? "touch" : "pointer"} mutation cancels the drop and releases gesture listeners`, async ({
    page,
  }) => {
    if (touch) await page.setViewportSize({ width: 390, height: 844 });
    const listeners = await trackGestureListeners(page);
    const baseline = await listeners.snapshot();
    const source = page.getByRole("button", { name: "Reorder Song 0002", exact: true });
    const box = await source.boundingBox();
    if (!box) throw new Error("Missing drag source");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const session = await page.context().newCDPSession(page);
    if (touch) {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
    } else {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 15, { steps: 3 });
    }
    await expect(page.locator(".queue-drag-preview")).toBeVisible();
    await expect
      .poll(async () => (await listeners.snapshot()).length)
      .toBeGreaterThan(baseline.length);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("queue-prototype-next"));
    });
    await expect(page.getByTestId("current")).toHaveText("entry:2");
    await expect(page.locator(".queue-drag-preview")).toHaveCount(0);
    if (touch)
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    else await page.mouse.up();
    await session.detach();

    await expect(page.getByTestId("moves")).toHaveText("0");
    await expect.poll(listeners.snapshot).toEqual(baseline);
    const next = page.getByRole("button", { name: "Reorder Song 0003", exact: true });
    await next.dragTo(page.getByRole("button", { name: "Reorder Song 0005", exact: true }), {
      steps: 10,
    });
    await expect(page.getByTestId("moves")).toHaveText("1");
    await expect.poll(listeners.snapshot).toEqual(baseline);
    await listeners.close();
  });
}
