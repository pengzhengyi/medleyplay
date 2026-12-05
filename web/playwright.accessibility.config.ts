import { defineConfig, devices } from "@playwright/test";

import { SIGNED_IN } from "./e2e/accessibility/fixtures";
import { withPlayerBuild } from "./e2e/player-build";

const baseURL = "http://127.0.0.1:4181";

export default defineConfig({
  testDir: "./e2e/accessibility",
  workers: 1,
  forbidOnly: true,
  timeout: 45_000,
  outputDir: ".cache/accessibility-traces",
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: ".cache/accessibility-report" }],
    ["json", { outputFile: ".cache/accessibility-results.json" }],
  ],
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    headless: true,
    locale: "en-US",
    colorScheme: "light",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "setup", testMatch: "setup.spec.ts" },
    {
      name: "accessibility",
      testMatch: ["journeys.spec.ts", "views.spec.ts"],
      use: { storageState: SIGNED_IN },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: withPlayerBuild(
      "uv run --locked --project .. python e2e/serve.py",
      ".cache/accessibility-client",
    ),
    env: { MEDLEYPLAY_E2E_ACCESSIBILITY: "1", MEDLEYPLAY_E2E_LOCAL_ONLY: "1" },
    url: `${baseURL}/api/setup`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
