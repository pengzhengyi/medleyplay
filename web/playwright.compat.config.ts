import { defineConfig, devices } from "@playwright/test";

import { COMPATIBILITY_CLIENT, COMPATIBILITY_ZIP_SECONDS, SIGNED_IN } from "./e2e/fixtures";
import { withPlayerBuild } from "./e2e/player-build";

const clientOnly =
  process.platform === "win32" || process.env.MEDLEYPLAY_COMPAT_CLIENT_ONLY === "1";
const baseURL = "http://127.0.0.1:4174";
const smoke = {
  testMatch: "compatibility.spec.ts",
  grep: clientOnly ? /@desktop/ : /@desktop|@host/,
  ...(clientOnly ? {} : { dependencies: ["compat-setup"] }),
};
const desktop = clientOnly ? {} : { storageState: SIGNED_IN };
const preview = "npm run preview -- --config e2e/compatibility-preview.ts";

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI
    ? [
        ["list"],
        ["html", { open: "never" }],
        ["json", { outputFile: ".cache/compatibility-results.json" }],
      ]
    : "list",
  use: { baseURL, headless: true, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    {
      ...smoke,
      name: "chrome",
      use: { ...devices["Desktop Chrome"], ...desktop, channel: "chrome" },
    },
    ...(clientOnly
      ? [{ ...smoke, name: "edge", use: { ...devices["Desktop Edge"], channel: "msedge" } }]
      : [
          { name: "compat-setup", testMatch: "setup.ts" },
          {
            ...smoke,
            name: "webkit",
            use: { ...devices["Desktop Safari"], storageState: SIGNED_IN },
          },
          {
            ...smoke,
            name: "webkit-phone",
            grep: /@phone/,
            use: { ...devices["iPhone 15"], storageState: SIGNED_IN },
          },
        ]),
  ],
  webServer: {
    command: clientOnly
      ? withPlayerBuild(
          `${preview} --host 127.0.0.1 --port 4174 --strictPort`,
          COMPATIBILITY_CLIENT,
        )
      : withPlayerBuild("uv run --locked --project .. python e2e/serve.py"),
    env: {
      MEDLEYPLAY_E2E_LOCAL_ONLY: "1",
      MEDLEYPLAY_E2E_ZIP_SECONDS: String(COMPATIBILITY_ZIP_SECONDS),
    },
    url: clientOnly ? baseURL : `${baseURL}/api/setup`,
    reuseExistingServer: false,
    stdout: "pipe",
    timeout: 180_000,
  },
});
