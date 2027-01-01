// A real temporary 503: a server that can't tell whether a database's file is
// the one it had, because its bookmark is lost, holds the database's changes
// (SYNC_PENDING) until it has synced with another server that holds it. The
// client tries the save again after Retry-After, so the person sees
// it saving, then saved, with nothing to do.
//
// Two servers of their own, started here (not the shared one): A with the
// fake provider, and B, which joins A. The test app is served for B by a
// second vite preview. A database of A's is added to B; then A stops, B
// restarts without its bookmarks (its writes now wait for A), the save is made
// on B, and A comes back within the client's 30 s of trying.

import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addressBook, api, docPath, makeAddress, screen, signIn, unique } from "./helpers.ts";

const PROVIDER = 5230;
const A = "http://127.0.0.1:5231";
const B = "http://127.0.0.1:5232";
const APP_B = "http://127.0.0.1:5233";

test.describe.configure({ mode: "serial" });
test.setTimeout(240_000);

const VITE = join(dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin", "vite.js");
const running = new Set<ChildProcess>();

function start(args: string[], env: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, args, { cwd: join(import.meta.dirname, ".."), env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe"] });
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

async function answering(url: string): Promise<void> {
  await expect
    .poll(() => fetch(url).then((response) => response.status, () => 0), { timeout: 90_000, intervals: [250] })
    .toBe(200);
}

const dataDir = (name: "a" | "b", project: string): string => join(tmpdir(), `cromdb-vue-e2e-sync-${project}-${name}`);

const devServer = (name: "a" | "b", project: string, fresh: boolean): string[] => [
  "../server/scripts/dev-server.ts",
  ...(fresh ? ["--fresh"] : []),
  "--data",
  dataDir(name, project),
  ...(name === "a"
    ? ["--public-url", A, "--listen", "127.0.0.1:5231", "--provider-port", String(PROVIDER), "--redirect", APP_B]
    : ["--join", A, "--server-name", "dev-server-2", "--public-url", APP_B, "--listen", "127.0.0.1:5232"]),
];

test.afterAll(async () => {
  await Promise.all([...running].map(stop));
});

/** Signs Ada in on A's own pages (the admin UI A serves), for its API. */
async function adaOnA(page: Page): Promise<void> {
  await page.goto(`${A}/auth/login?returnTo=${encodeURIComponent("/")}`);
  await page.getByRole("link", { name: /^Ada Admin/ }).click();
  await expect(page).toHaveURL((url) => url.origin === A);
}

test("a save while the server waits to sync goes through once it has", async ({ browser }, info) => {
  const project = info.project.name;
  let serverA = start(devServer("a", project, true));
  await answering(`${A}/api/v0/health`);
  let serverB = start(devServer("b", project, true));
  // --bypass-lock: a second preview of the same app, which Vite otherwise refuses.
  start([VITE, "preview", "-c", "e2e/vite.config.ts", "--port", "5233", "--bypass-lock"], { CROMDB_SERVER: B });
  await answering(`${APP_B}/`);

  const onA = await (await browser.newContext()).newPage();
  await adaOnA(onA);
  // B asks to join; Ada approves it on A.
  await expect.poll(async () => (await api<{ joinRequests: unknown[] }>(onA, "GET", "/api/v0/server/servers")).body.joinRequests.length, { timeout: 30_000 }).toBe(1);
  const { body: view } = await api<{ joinRequests: { requestId: string }[] }>(onA, "GET", "/api/v0/server/servers");
  expect((await api(onA, "POST", `/api/v0/server/join-requests/${view.joinRequests[0]?.requestId}/approve`)).status).toBe(200);
  const db = await addressBook(onA, unique(info, "Held"));
  const made = await makeAddress(onA, db, { city: "Oslo", zip: "0150", notes: "first" });

  // Ada on B, through the test app, once B has joined.
  await answering(`${B}/api/v0/health`);
  const context = await browser.newContext({ baseURL: APP_B });
  const page = await context.newPage();
  await signIn(page, "ada");
  const servers = await api<{ servers: { serverId: string; self: boolean }[] }>(page, "GET", "/api/v0/server/servers");
  const aId = servers.body.servers.find((server) => !server.self)?.serverId ?? "";
  expect((await api(page, "POST", `/api/v0/server/servers/${aId}/sync`)).status).toBe(200);
  expect((await api(page, "POST", `/api/v0/server/databases/${db}/add-here`)).status).toBe(200);
  await page.goto(docPath(db, made.id));
  await expect(page.getByLabel("Notes")).toHaveValue("first");
  await page.getByLabel("Notes").fill("saved while held");

  // A stops; B restarts with its bookmarks lost, so its changes to the
  // database wait for A.
  await stop(serverA);
  await stop(serverB);
  rmSync(join(dataDir("b", project), "bookmarks"), { recursive: true });
  rmSync(join(`${dataDir("b", project)}-backups`, "bookmarks"), { recursive: true });
  serverB = start(devServer("b", project, false));
  await answering(`${B}/api/v0/health`);

  const held = page.waitForResponse((response) => response.request().method() === "PUT" && response.status() === 503);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const answer = await held;
  expect(((await answer.json()) as { error: { code: string } }).error.code).toBe("SYNC_PENDING");
  // Still saving: the client waits Retry-After and tries again, the person does nothing.
  await expect(page.getByRole("status").filter({ hasText: /^Saving$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await screen(page, info, "saving-while-held");

  // A comes back; B syncs with it (a round now, as its next one is a minute off after failing).
  serverA = start(devServer("a", project, false));
  await answering(`${A}/api/v0/health`);
  const other = await context.newPage();
  await other.goto("/");
  await expect.poll(async () => (await api(other, "POST", `/api/v0/server/servers/${aId}/sync`)).status, { timeout: 20_000 }).toBe(200);

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await adaOnA(onA);
  await expect.poll(async () => {
    await api(other, "POST", `/api/v0/server/servers/${aId}/sync`);
    return (await api<{ content: { notes: string } }>(onA, "GET", `/api/v0/databases/${db}/documents/${made.id}`)).body.content.notes;
  }, { timeout: 20_000 }).toBe("saved while held");
  await context.close();
  await onA.context().close();
});
