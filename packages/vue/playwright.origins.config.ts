// @cromdb/vue in real browsers, with the app on another address than the
// server: the test app (e2e/app), served by vite preview at
// app.cromdb.localhost, calls a cromdb-server at db.cromdb.localhost with
// the person's session (e2e/origins/addresses.ts says which is which). Once
// over http and once over https, the server serving HTTPS itself with the
// test-only certificate in e2e/origins/fixtures. "npm run test:browser" runs
// this after playwright.config.ts.
//
// Chromium and Firefox are told directly that the test's host names are
// this machine, so neither a hosts file nor the system's resolver is
// involved.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { CERT_FILE, HOST_NAMES, KEY_FILE, ORIGINS, type Origins } from "./e2e/origins/addresses.ts";
import type { OriginsOptions } from "./e2e/origins/fixture.ts";

const DESKTOP = { width: 1280, height: 800 };
const chromiumResolver = { args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1"] };
const firefoxResolver = { "network.dns.localDomains": HOST_NAMES.join(",") };

const tls = (o: Origins) => (o.scheme === "https" ? ["--tls-cert", `"${CERT_FILE}"`, "--tls-key", `"${KEY_FILE}"`] : []);
const port = (url: string) => new URL(url).port;

type WebServer = Exclude<NonNullable<PlaywrightTestConfig["webServer"]>, readonly unknown[]>;

function servers(o: Origins): WebServer[] {
  return [
    {
      command: [
        "node ../server/scripts/dev-server.ts --fresh",
        `--public-url ${o.server} --listen 127.0.0.1:${port(o.server)} --provider-port ${o.providerPort}`,
        `--data "${join(tmpdir(), `cromdb-vue-e2e-origins-${o.scheme}`)}"`,
        `--allowed-origin ${o.app} --allowed-origin ${o.otherSite}`,
        ...tls(o),
      ].join(" "),
      url: `${o.scheme}://127.0.0.1:${port(o.server)}/api/v0/health`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      // --bypass-lock: two previews of the same app run at once, which Vite otherwise refuses.
      command: `npx vite preview -c e2e/vite.config.ts --port ${port(o.app)} --bypass-lock`,
      url: `${o.scheme}://127.0.0.1:${port(o.app)}/`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 30_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        CROMDB_BASE_URL: o.server,
        ...(o.scheme === "https" ? { CROMDB_TLS_CERT: CERT_FILE, CROMDB_TLS_KEY: KEY_FILE } : {}),
      },
    },
  ];
}

export default defineConfig<OriginsOptions>({
  testDir: "e2e/origins",
  // One server per scheme for all, one test at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env["CI"] !== undefined,
  retries: 0,
  timeout: 60_000,
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["github"]],
  use: {
    locale: "en-US",
    timezoneId: "UTC",
    trace: "retain-on-failure",
    ignoreHTTPSErrors: true,
  },
  projects: (["http", "https"] as const).flatMap((scheme) => [
    {
      name: `chromium-${scheme}`,
      use: { ...devices["Desktop Chrome"], viewport: DESKTOP, baseURL: ORIGINS[scheme].app, origins: ORIGINS[scheme], launchOptions: chromiumResolver },
    },
    {
      name: `firefox-${scheme}`,
      use: { ...devices["Desktop Firefox"], viewport: DESKTOP, baseURL: ORIGINS[scheme].app, origins: ORIGINS[scheme], launchOptions: { firefoxUserPrefs: firefoxResolver } },
    },
  ]),
  webServer: [...servers(ORIGINS.http), ...servers(ORIGINS.https)],
});
