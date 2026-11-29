import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

export default defineConfig({
  testDir: "./e2e/queue-windowing",
  outputDir: process.env.QUEUE_WINDOW_RESULTS ?? join(tmpdir(), "medleyplay-queue-windowing"),
  workers: 1,
  timeout: 30_000,
  use: {
    baseURL: "http://127.0.0.1:4498",
    ...(process.env.CI ? {} : { channel: "chrome" }),
    headless: true,
    launchOptions: { args: ["--mute-audio"] },
    viewport: { width: 1280, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command:
      "npx --no-install vite build --config queue-windowing.config.ts && npx --no-install vite preview --config queue-windowing.config.ts --host 127.0.0.1 --port 4498 --strictPort",
    url: "http://127.0.0.1:4498/queue-windowing.html",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
