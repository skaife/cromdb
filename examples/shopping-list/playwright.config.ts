// The app in Chromium and Firefox, built and served by vite preview beside
// a real CromDB server (the repository's development server, with its fake
// login provider and the people Ada, Bob and Ivy). Run from
// examples/shopping-list after "npm run build" at the repository's root:
// "npm run test:browser". Set CROMDB_SCREENS to a folder to save
// screenshots there.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const SERVER_PORT = 5301;
const APP_PORT = 5302;
const PROVIDER_PORT = 5300;
const DESKTOP = { width: 1280, height: 800 };
const devServer = join(import.meta.dirname, "..", "..", "packages", "server", "scripts", "dev-server.ts");

export default defineConfig({
  testDir: "e2e",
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
        `node "${devServer}" --fresh`,
        `--public-url http://127.0.0.1:${APP_PORT} --listen 127.0.0.1:${SERVER_PORT}`,
        `--provider-port ${PROVIDER_PORT} --data "${join(tmpdir(), "cromdb-shopping-list-e2e")}"`,
      ].join(" "),
      url: `http://127.0.0.1:${SERVER_PORT}/api/v0/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "npx vite preview",
      env: { CROMDB_SERVER: `http://127.0.0.1:${SERVER_PORT}`, APP_HOST: "127.0.0.1", APP_PORT: String(APP_PORT) },
      url: `http://127.0.0.1:${APP_PORT}/`,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
