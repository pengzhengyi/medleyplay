/** @file Selects a display mode through the public list controls. */

import { type Locator, type Page } from "@playwright/test";

type Mode = "All" | "Partial";

export function displayTrigger(container: Page | Locator, mode?: Mode): Locator {
  return container.getByRole("button", {
    name: mode === undefined ? /^Display: (All|Partial)$/u : `Display: ${mode}`,
    exact: true,
  });
}

export async function chooseListDisplay(
  page: Page,
  trigger: Locator,
  mode: Mode,
  input: "pointer" | "keyboard" | "without-scroll" = "pointer",
) {
  const choice = page.getByRole("menuitemradio", { name: mode, exact: true });
  switch (input) {
    case "without-scroll":
      // Activate the menu without bringing its offscreen trigger into view.
      await trigger.dispatchEvent("keydown", { key: "Enter" });
      await choice.dispatchEvent("click");
      break;
    case "keyboard":
      await trigger.press("Enter");
      await choice.press("Enter");
      break;
    case "pointer":
      await trigger.click();
      await choice.click();
      break;
  }
}
