// The components (@cromdb/vue/components) in real browsers: the test app
// (e2e/components/app), the Task form of the wireframes, served by vite
// preview beside a real cromdb-server with the fake login provider, as
// playwright.config.ts does for the composables. "npm run test:browser"
// builds the app and runs this last. Chromium and Firefox at desktop
// width; the tests make their own phone-width and dark pages. Set
// CROMDB_SCREENS to a folder to save screenshots there.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { APP_PORT, SERVER_PORT } from "./e2e/components/vite.config.ts";

const PROVIDER_PORT = 5290;
const DESKTOP = { width: 1280, height: 800 };

export default defineConfig({
  testDir: "e2e/components",
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env["CI"] !== undefined,
  retries: 0,
  timeout: 60_000,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["github"]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    locale: "en-US",
    timezoneId: "UTC",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: DESKTOP } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: DESKTOP } },
  ],
  webServer: [
    {
      command: [
        "node ../server/scripts/dev-server.ts --fresh",
        `--public-url http://127.0.0.1:${APP_PORT} --listen 127.0.0.1:${SERVER_PORT}`,
        `--provider-port ${PROVIDER_PORT} --data "${join(tmpdir(), "cromdb-vue-e2e-components")}"`,
      ].join(" "),
      url: `http://127.0.0.1:${SERVER_PORT}/api/v0/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "npx vite preview -c e2e/components/vite.config.ts",
      url: `http://127.0.0.1:${APP_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
