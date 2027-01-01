// @cromdb/vue in real browsers: the test app (e2e/app) on the composables,
// served by vite preview, against a real cromdb-server with the fake login
// provider (scripts/dev-server.ts in the server package). Build everything
// first (npm run build at the root); "npm run test:browser" builds the test
// app itself.
//
// Desktop width only, in Chromium and Firefox: the package draws nothing,
// so there is no layout to test at phone width. Set CROMDB_SCREENS to a
// folder to save screenshots of the key moments there.
//
// @playwright/test is pinned to an exact version, as in the admin UI (see its
// playwright.config.ts for why).

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

export const APP_PORT = 5222;
const SERVER_PORT = 5221;
const PROVIDER_PORT = 5220;
const DESKTOP = { width: 1280, height: 800 };

export default defineConfig({
  testDir: "e2e",
  // The tests on two origins, the tutorial's and the components' have their
  // own configs (playwright.origins.config.ts, playwright.first-app.config.ts,
  // playwright.components.config.ts).
  testIgnore: ["origins/**", "first-app/**", "components/**"],
  // One server for all, one test at a time.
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
        `--provider-port ${PROVIDER_PORT} --data "${join(tmpdir(), "cromdb-vue-e2e")}"`,
      ].join(" "),
      url: `http://127.0.0.1:${SERVER_PORT}/api/v0/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "npx vite preview -c e2e/vite.config.ts",
      url: `http://127.0.0.1:${APP_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
