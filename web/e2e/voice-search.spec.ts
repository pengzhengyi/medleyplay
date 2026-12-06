import { expect, test } from "@playwright/test";

test("voice text in Bilibili stays editable and does not look up a video by itself", async ({
  page,
}) => {
  let lookups = 0;
  await page.route("**/api/features", (route) =>
    route.fulfill({
      json: { providers: { source_resolver: ["bilibili"] }, ai_set_up: false },
    }),
  );
  await page.route("**/api/links/lookups", (route) => {
    if (route.request().method() === "POST") lookups++;
    return route.fulfill({ json: [] });
  });
  await page.addInitScript(() => {
    localStorage.setItem("medleyplay.voice-input-enabled", "yes");
    class FakeRecognition {
      static available() {
        return Promise.resolve("available");
      }

      get processLocally() {
        return this.local;
      }

      set processLocally(value: boolean) {
        this.local = value;
      }

      local = false;
      onstart?: () => void;
      onend?: () => void;
      onresult?: (event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void;

      start() {
        if (!this.local) throw new Error("Expected local speech only.");
        this.onstart?.();
        setTimeout(() => {
          this.onresult?.({ results: [{ isFinal: true, 0: { transcript: "BV1Xx41117Tz" } }] });
          this.onend?.();
        }, 0);
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: FakeRecognition });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/library");
  await page.getByRole("radio", { name: "Bilibili" }).check();
  const search = page.getByRole("combobox", { name: "Search" });
  const mic = page.getByRole("button", { name: "Dictate Search" });

  await expect(mic).toBeInViewport({ ratio: 0.99 });
  await mic.press("Enter");

  await expect(search).toHaveValue("BV1Xx41117Tz");
  await expect(search).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/library$/u);
  expect(lookups).toBe(0);
  await search.fill("A corrected query");
  await expect(search).toHaveValue("A corrected query");
});
