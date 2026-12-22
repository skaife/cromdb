// The "Your first app" tutorial (docs/first-app.md) in real browsers: its
// app (e2e/first-app), built from the files the tutorial shows, served by
// vite preview on http://localhost:5272, calling a cromdb-server on
// http://localhost:5271 that lists the app's address, as the tutorial sets
// up localhost:5173 and localhost:8080. "npm run test:browser" builds the
// app and runs this after the other two configs.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { APP_PORT, SERVER } from "./e2e/first-app/vite.config.ts";

const APP = `http://localhost:${APP_PORT}`;
const PROVIDER_PORT = 5270;
const DESKTOP = { width: 1280, height: 800 };

export default defineConfig({
  testDir: "e2e/first-app",
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env["CI"] !== undefined,
  retries: 0,
  timeout: 60_000,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["github"]],
  use: {
    baseURL: APP,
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
        `--public-url ${SERVER} --listen 127.0.0.1:${new URL(SERVER).port}`,
        `--provider-port ${PROVIDER_PORT} --data "${join(tmpdir(), "cromdb-vue-e2e-first-app")}"`,
        `--allowed-origin ${APP}`,
      ].join(" "),
      url: `http://127.0.0.1:${new URL(SERVER).port}/api/v0/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "npx vite preview -c e2e/first-app/vite.config.ts",
      url: `http://127.0.0.1:${APP_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
