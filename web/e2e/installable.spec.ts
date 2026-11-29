import { expect, test } from "@playwright/test";

interface AppManifest {
  url: string;
  errors: { message: string; critical: number }[];
  data?: string;
}

interface ManifestIcon {
  src: string;
  type: string;
}

test("the browser reads the page's app manifest without an error", async ({ page }) => {
  await page.goto("/");
  const devtools = await page.context().newCDPSession(page);

  const manifest = (await devtools.send("Page.getAppManifest")) as AppManifest;

  expect(manifest.url).toMatch(/\/manifest\.webmanifest$/u);
  expect(manifest.errors).toEqual([]);
  expect(JSON.parse(manifest.data ?? "{}")).toMatchObject({ name: "medleyplay", start_url: "/" });
});

test("the server sends every icon the manifest names, as an image", async ({ request }) => {
  const manifest = (await (await request.get("/manifest.webmanifest")).json()) as {
    icons: ManifestIcon[];
  };

  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()["content-type"], icon.src).toBe(icon.type);
  }
});
