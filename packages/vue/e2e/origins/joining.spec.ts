// A real temporary 503 from a server on another address: while a server
// waits to join a deployment it answers 503 JOINING with Retry-After. The
// app on another address can read Retry-After (the server exposes it), and
// its client keeps asking until the server has joined, so the app goes on
// to offer sign-in with nothing for the person to do.
//
// Servers of its own, started here: A with the fake provider, at its IP
// address, and B at db.cromdb.localhost, which joins A and lists the app at
// app.cromdb.localhost. Over http only: what is tested here doesn't depend
// on the scheme, and the other tests cover https.

import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JOINING } from "./addresses.ts";
import { call, expect, signInOnServer, test } from "./fixture.ts";

test.setTimeout(180_000);

const VITE = join(dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin", "vite.js");
const running = new Set<ChildProcess>();

function start(args: string[], env: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, args, { cwd: join(import.meta.dirname, "..", ".."), env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
  running.add(child);
  child.on("exit", () => running.delete(child));
  return child;
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.on("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

/** Waits for a server that listens on 127.0.0.1 at url's port. */
async function answering(url: string): Promise<void> {
  const local = `http://127.0.0.1:${new URL(url).port}${new URL(url).pathname}`;
  await expect.poll(() => fetch(local).then((response) => response.status, () => 0), { timeout: 90_000, intervals: [250] }).toBe(200);
}

// Stopped after each run, so the next project finds the ports free.
test.afterEach(async () => {
  await Promise.all([...running].map(stop));
});

test("a server still joining answers 503 with a Retry-After the app reads, and the app waits it out", async ({ browser, origins }, info) => {
  test.skip(origins.scheme !== "http", "Over http only");
  const data = (name: string) => join(tmpdir(), `cromdb-vue-e2e-origins-join-${info.project.name}-${name}`);
  const port = (url: string) => new URL(url).port;
  start(["../server/scripts/dev-server.ts", "--fresh", "--data", data("a"), "--public-url", JOINING.a, "--listen", `127.0.0.1:${port(JOINING.a)}`, "--provider-port", String(JOINING.providerPort), "--redirect", JOINING.b]);
  await answering(`${JOINING.a}/api/v0/health`);
  start([
    "../server/scripts/dev-server.ts",
    "--fresh",
    "--data",
    data("b"),
    "--join",
    JOINING.a,
    "--server-name",
    "dev-server-2",
    "--public-url",
    JOINING.b,
    "--listen",
    `127.0.0.1:${port(JOINING.b)}`,
    "--allowed-origin",
    JOINING.app,
  ]);
  start([VITE, "preview", "-c", "e2e/vite.config.ts", "--port", port(JOINING.app)], { CROMDB_BASE_URL: JOINING.b });
  await answering(`${JOINING.b}/api/v0/health`);
  await answering(`${JOINING.app}/`);

  // B has asked to join: the app opens, and its client is told to wait.
  const onA = await (await browser.newContext()).newPage();
  await signInOnServer(onA, JOINING.a, "ada");
  const servers = `${JOINING.a}/api/v0/server/servers`;
  await expect.poll(async () => (await call<{ joinRequests: unknown[] }>(onA, "GET", servers)).body.joinRequests.length, { timeout: 30_000 }).toBe(1);
  const page = await (await browser.newContext()).newPage();
  const held = page.waitForResponse((response) => response.url().startsWith(`${JOINING.b}/api/v0/me`) && response.status() === 503);
  await page.goto(`${JOINING.app}/`);
  await held;
  await expect(page.getByText("Checking who is signed in")).toBeVisible();
  const waiting = await call<{ error: { code: string } }>(page, "GET", `${JOINING.b}/api/v0/me`);
  expect(waiting.status).toBe(503);
  expect(waiting.body.error.code).toBe("JOINING");
  expect(waiting.retryAfter).toBe("5");

  // Ada approves B on A; once B has joined, the app's next try is answered.
  const { body: view } = await call<{ joinRequests: { requestId: string }[] }>(onA, "GET", servers);
  expect((await call(onA, "POST", `${JOINING.a}/api/v0/server/join-requests/${view.joinRequests[0]?.requestId}/approve`)).status).toBe(200);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.context().close();
  await onA.context().close();
});
