import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`the Language dropdown is compact with an inset keyboard focus ring at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/settings");
    const input = page.getByRole("region", { name: "Input and language" });
    const language = input.getByRole("combobox", { name: "Language" });

    await input.getByRole("button", { name: "Input and language", exact: true }).focus();
    await page.keyboard.press("Tab");

    await expect(language).toBeFocused();
    const layout = await language.evaluate((select: HTMLSelectElement) => {
      const label = [...select.labels].at(0)?.firstChild;
      if (label == null) throw new Error("The control has no visible label.");
      const text = document.createRange();
      text.selectNodeContents(label);
      const box = select.getBoundingClientRect();
      const focus = getComputedStyle(select);
      return {
        gap: box.left - text.getBoundingClientRect().right,
        width: box.width,
        height: box.height,
        ringStyle: focus.outlineStyle,
        ringWidth: Number.parseFloat(focus.outlineWidth),
        ringOffset: Number.parseFloat(focus.outlineOffset),
        shadow: focus.boxShadow,
      };
    });
    expect(layout.gap).toBeGreaterThanOrEqual(8);
    expect(layout.width).toBeLessThan(210);
    expect(layout.height).toBeGreaterThanOrEqual(32);
    expect(layout.height).toBeLessThanOrEqual(40);
    expect(layout.ringStyle).toBe("solid");
    expect(layout.ringWidth).toBeGreaterThanOrEqual(2);
    expect(layout.ringOffset).toBeLessThan(0);
    expect(layout.shadow).toBe("none");
  });

  test(`the language switch translates help and controls without translating music at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/settings");
    const main = page.getByRole("main");
    const language = main.getByRole("combobox", { name: "Language" });
    await expect(main.getByText("The color of buttons, links, and what's playing.")).toBeVisible();

    await language.focus();
    await language.selectOption("zh-Hans");

    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
    await expect(main.getByRole("combobox", { name: "语言" })).toBeFocused();
    await expect(main.getByRole("navigation", { name: "设置分类" })).toBeVisible();
    const input = main.getByRole("region", { name: "输入与语言" });
    const script = input.getByRole("group", { name: "中文简繁偏好" });
    await expect(script.getByRole("radio", { name: "默认" })).toBeChecked();
    await expect(script.getByText(/不会自动转换文本/u)).toBeVisible();
    const appearance = main.getByRole("region", { name: "外观" });
    const help = appearance.getByText(/按钮、链接和正在播放/u);
    await expect(help).toBeVisible();
    expect(
      await help.evaluate((element) => {
        const card = element.closest(".settings-section");
        if (card === null) return false;
        const bounds = element.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= window.innerWidth;
      }),
    ).toBe(true);

    await page.goto("/#/downloaded");
    await expect(main.getByText("暂无已下载的歌曲。")).toBeVisible();
    const downloads = main.getByRole("navigation", { name: "下载页面快捷导航" });
    await expect(downloads).toBeVisible();
    await expect(downloads.getByRole("tab", { name: "正在下载" })).toBeVisible();
    await expect(downloads.getByRole("tab", { name: "需要处理" })).toBeVisible();
    await expect(downloads.getByRole("tab", { name: "已下载", selected: true })).toBeVisible();
    await expect(downloads.getByRole("link", { name: "查看存储" })).toBeVisible();
    await downloads.getByRole("tab", { name: "正在下载" }).click();
    await expect(main.getByRole("searchbox", { name: "筛选下载活动" })).toBeVisible();
    await page.goto("/");
    await expect(main.getByRole("button", { name: "Alpha", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "搜索" })).toBeVisible();
  });

  test(`Chinese script choices work with a keyboard and fit at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
    await page.addInitScript(() =>
      Object.defineProperty(window, "isSecureContext", { value: false }),
    );
    await page.goto("/#/settings?section=input-and-language");

    const input = page.getByRole("region", { name: "Input and language" });
    await expect(input.getByRole("button", { name: "Input and language" })).toBeFocused();
    await expect(input.getByText(/use your keyboard or device dictation/u)).toBeVisible();
    await expect(input.getByRole("switch", { name: "Try on-device voice input" })).toHaveCount(0);
    const script = input.getByRole("group", { name: "Chinese script" });
    const neutral = script.getByRole("radio", { name: "Default" });
    const simplified = script.getByRole("radio", { name: "Prefer Simplified Chinese" });
    const traditional = script.getByRole("radio", { name: "Prefer Traditional Chinese" });
    await traditional.hover();
    await expect(page.getByRole("tooltip")).toHaveText(/convert Chinese lyrics to Traditional/u);
    const tooltipBottom = await page
      .locator(".control-hint")
      .evaluate((element) => element.getBoundingClientRect().bottom);
    for (const radio of [neutral, simplified, traditional]) {
      const bounds = await radio.boundingBox();
      if (bounds === null) throw new Error("Missing bounds for a Chinese script choice.");
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y).toBeGreaterThanOrEqual(tooltipBottom);
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    await expect(neutral).toBeChecked();
    await input.getByRole("combobox", { name: "Language" }).focus();
    await page.keyboard.press("Tab");
    await expect(neutral).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveText(/Keep text as written/u);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(simplified).toBeChecked();
    await page.keyboard.press("ArrowRight");
    await expect(traditional).toBeChecked();

    await page.reload();
    await expect(traditional).toBeChecked();
  });
}

test("the saved Chinese script preference offers a manual lyrics draft edit", async ({ page }) => {
  await page.goto("/#/settings?section=input-and-language");
  await page.getByRole("radio", { name: "Prefer Traditional Chinese" }).click();
  await page.goto("/#/library");
  await page.getByRole("button", { name: "More actions for Alpha" }).click();
  await page.getByRole("menuitem", { name: "Edit details…" }).click();
  const details = page.getByRole("dialog", { name: "Edit details", exact: true });
  await details.getByRole("button", { name: "Lyrics", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Lyrics", exact: true });
  const draft = editor.getByRole("textbox", { name: "Lyrics" });
  const original = "[00:01.25] 春风  \n";

  await draft.fill(original);
  const convert = editor.getByRole("button", { name: "Convert to Traditional Chinese" });
  await expect(convert).toBeVisible();
  await expect(draft).toHaveValue(original);
  await convert.click();
  await expect(draft).toHaveValue("[00:01.25] 春風  \n");

  await editor.getByRole("button", { name: "Undo conversion" }).click();
  await expect(draft).toHaveValue(original);
});
