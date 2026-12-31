// An old database file really put back, on a real server that syncs with
// another: two servers of this test's own, started, stopped and started
// again here, so nothing of the others' is touched. The notice, its one
// button, and what everyone has afterwards. Nothing in the replies is
// written by the test.

import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { checkScreen, logIn, openMenu, openServers, watch } from "./helpers.ts";

const [PROVIDER, ONE, TWO] = [5202, 5203, 5204];
const NAME = "Plans";
const url = (port: number) => `http://127.0.0.1:${port}`;

/** A dev server of this test's, on its own data directory. */
class Site {
  readonly #args: string[];
  readonly #port: number;
  readonly data: string;
  #child: ChildProcess | undefined;

  constructor(folder: string, port: number, args: string[]) {
    this.#port = port;
    this.data = join(folder, String(port));
    this.#args = ["../server/scripts/dev-server.ts", "--public-url", url(port), "--listen", `127.0.0.1:${port}`, "--data", this.data, ...args];
  }

  async start(): Promise<void> {
    this.#child = spawn(process.execPath, this.#args, { stdio: "ignore" });
    await expect.poll(() => fetch(`${url(this.#port)}/api/v0/health`).then((response) => response.ok, () => false), { timeout: 60_000 }).toBe(true);
  }

  async stop(): Promise<void> {
    const child = this.#child;
    this.#child = undefined;
    if (child === undefined || child.exitCode !== null) return;
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await gone;
  }

  /** Its only database's file. */
  file(): string {
    const folder = join(this.data, "databases");
    const [file, ...more] = readdirSync(folder).filter((name) => name.endsWith(".cromdb"));
    if (file === undefined || more.length > 0) throw new Error(`Not one database in ${folder}`);
    return join(folder, file);
  }
}

async function pageOn(browser: Browser, port: number): Promise<Page> {
  const context = await browser.newContext({ baseURL: url(port), locale: "en-US", timezoneId: "UTC" });
  return context.newPage();
}

/** One request as the person logged in on the page. */
async function call<T = Record<string, unknown>>(page: Page, method: string, path: string, body?: unknown, ifMatch?: string): Promise<T> {
  return (await page.evaluate(
    async ([method, path, body, ifMatch]) => {
      const response = await fetch(path as string, {
        method: method as string,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(ifMatch === undefined ? {} : { "if-match": ifMatch as string }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
      return text === "" ? undefined : JSON.parse(text);
    },
    [method, path, body, ifMatch] as const,
  )) as T;
}

test("an old file really put back: the notice, one button, and every edit is on both servers or in a conflict", async ({ browser }, info) => {
  test.setTimeout(180_000);
  const folder = mkdtempSync(join(tmpdir(), "cromdb-old-file-e2e-"));
  const one = new Site(folder, ONE, ["--provider-port", String(PROVIDER), "--redirect", url(TWO)]);
  const two = new Site(folder, TWO, ["--join", url(ONE), "--server-name", "dev-server-2"]);
  try {
    await one.start();
    await two.start();
    const first = await pageOn(browser, ONE);
    await logIn(first, "ada");
    await openServers(first);
    await first.getByRole("button", { name: "Approve dev-server-2" }).click({ timeout: 30_000 });
    await first.getByRole("alertdialog").getByRole("button", { name: "Approve" }).click();
    const second = await pageOn(browser, TWO);
    await expect.poll(() => fetch(`${url(TWO)}/api/v0/me`).then((response) => response.status), { timeout: 30_000 }).toBe(401);
    await logIn(second, "ada");

    const firstId = (await call<{ servers: { serverId: string; self: boolean }[] }>(second, "GET", "/api/v0/server/servers")).servers.find((server) => !server.self)?.serverId ?? "";
    const sync = () => call(second, "POST", `/api/v0/server/servers/${firstId}/sync`);
    const { databaseId } = await call<{ databaseId: string }>(first, "POST", "/api/v0/databases", { name: NAME });
    const base = `/api/v0/databases/${databaseId}`;
    const make = async (page: Page, title: string, state: string) => (await call<{ id: string }>(page, "POST", `${base}/documents`, { content: { title, state } })).id;
    const change = async (page: Page, id: string, title: string, state: string) => {
      const { version } = await call<{ version: string }>(page, "GET", `${base}/documents/${id}`);
      await call(page, "PUT", `${base}/documents/${id}`, { content: { title, state } }, `"${version}"`);
    };
    const all = async (page: Page) => {
      const { documents } = await call<{ documents: { content: { title: string; state: string }; inConflict: boolean }[] }>(page, "POST", `${base}/find`, { limit: 50 });
      return documents.map(({ content, inConflict }) => `${content.title}: ${inConflict ? "in conflict" : content.state}`).sort();
    };
    const fence = await make(first, "Fence", "planned");
    const gate = await make(first, "Gate", "planned");
    await sync();
    await call(second, "POST", `/api/v0/server/databases/${databaseId}/add-here`);
    await sync();

    // Kept now, put back after the two have gone on.
    await two.stop();
    cpSync(two.file(), join(folder, "kept"));
    await two.start();
    await change(second, fence, "Fence", "painted");
    await change(second, gate, "Gate", "painted");
    await sync();
    await two.stop();
    const file = two.file();
    for (const end of ["", "-wal", "-shm"]) rmSync(`${file}${end}`, { force: true });
    cpSync(join(folder, "kept"), file);
    await two.start();

    const watched = await watch(second);
    // What people save on it before anyone looks: one new, one changed on both sides.
    await second.goto("/databases");
    await make(second, "Hedge", "trimmed");
    await change(second, gate, "Gate", "oiled");
    await second.goto(`/databases/${databaseId}`);
    const button = second.getByRole("button", { name: "Bring it up to date" });
    await expect(second.getByText("An old file of this database was put back.")).toBeVisible();
    await expect(button).toBeVisible();
    await checkScreen(second, info, "real-old-file", watched);
    await (await openMenu(second)).getByRole("link", { name: "Status" }).click();
    await expect(second.getByRole("region", { name: "Needs attention" })).toContainText(`${NAME}: an old file of this database was put back.`);
    await checkScreen(second, info, "real-old-file-status", watched);
    await second.getByRole("link", { name: "Bring it up to date on its page" }).click();
    await button.click();
    await expect(second.getByText("It is up to date.")).toBeVisible({ timeout: 30_000 });
    // The list under it is as the sync left it.
    await expect(second.getByRole("row").filter({ hasText: "Gate" })).toHaveClass(/conflict/);
    await checkScreen(second, info, "real-up-to-date", watched);

    await sync();
    const after = ["Fence: painted", "Gate: in conflict", "Hedge: trimmed"];
    expect(await all(second)).toEqual(after);
    expect(await all(first)).toEqual(after);
    await second.reload();
    await expect(second.getByRole("heading", { level: 1, name: NAME })).toBeVisible();
    await expect(second.locator(".banner")).toHaveCount(0);
    await checkScreen(second, info, "real-afterwards", watched);
    await first.context().close();
    await second.context().close();
  } finally {
    await two.stop();
    await one.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
