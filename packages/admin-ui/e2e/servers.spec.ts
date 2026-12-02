// Two servers: the dev server, and a second one that asks to join it. Ada
// approves the join on the first server's Servers page, after comparing the
// fingerprints the second one shows on its waiting screen; then she logs in
// on the second server too, with the same login, and both list both.
//
// The join happens once, in the first project that runs; the others find
// the second server joined, and check the Servers page on both.

import { expect, test, type Browser, type Page } from "@playwright/test";
import { SECOND_PORT } from "../playwright.config.ts";
import { checkScreen, logIn, openMenu, PEOPLE, watch } from "./helpers.ts";

const SECOND = `http://127.0.0.1:${SECOND_PORT}`;

/** The second server's pages, in a browser context of their own: cookies don't tell ports apart. */
async function secondPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: SECOND, locale: "en-US", timezoneId: "UTC" });
  return context.newPage();
}

/** Watches a page, but a waiting server's 503 for /api/v0/me and its 404 once joined are expected there. */
async function watchJoining(page: Page): Promise<{ problems: string[] }> {
  const watched = await watch(page);
  return {
    get problems() {
      return watched.problems.filter((problem) => !/status of (503|404)/.test(problem));
    },
  };
}

async function openServers(page: Page) {
  await (await openMenu(page)).getByRole("link", { name: "Servers" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Servers" })).toBeVisible();
}

async function logInSecond(page: Page) {
  await page.goto("/databases");
  await page.getByRole("link", { name: "Log in" }).click();
  await page.getByRole("link", { name: PEOPLE.ada }).click();
  await page.waitForURL((url) => url.pathname === "/databases" && url.port === String(SECOND_PORT));
  await page.getByRole("navigation", { name: "Main menu" }).waitFor();
}

test("a second server joins once a server admin approves it, comparing fingerprints", async ({ page, browser }, info) => {
  const watched = await watch(page);
  const second = await secondPage(browser);
  const secondWatched = await watchJoining(second);
  await second.goto("/");
  const waiting = second.getByRole("heading", { name: "dev-server-2 is joining a deployment" });
  const login = second.getByRole("link", { name: "Log in" });
  await expect(waiting.or(login)).toBeVisible();
  if (await waiting.isVisible()) {
    await expect(second.getByRole("status")).toHaveText("Waiting for a server admin of dev-server to approve it, on that server's Servers page.");
    const shown = (await second.locator(".fingerprints .mono").allTextContents()).map((text) => text.trim());
    await checkScreen(second, info, "joining-waiting", secondWatched);

    await logIn(page, "ada");
    await openServers(page);
    const requests = page.getByRole("table", { name: "Servers asking to join this deployment" });
    await expect(requests.getByRole("row").nth(1)).toContainText("dev-server-2");
    await expect(requests.getByRole("row").nth(1)).toContainText(shown[0] ?? "");
    await checkScreen(page, info, "servers-join-request", watched);
    await requests.getByRole("button", { name: "Approve dev-server-2" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Let dev-server-2 join?" });
    await expect(dialog).toContainText(shown[0] ?? "");
    await expect(dialog).toContainText(shown[1] ?? "");
    await checkScreen(page, info, "servers-approve", watched);
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^Approved dev-server-2\./ })).toBeVisible();
    // The waiting screen turns into the usual one by itself.
    await expect(login).toBeVisible({ timeout: 20_000 });
  }

  await logInSecond(second);
  await openServers(second);
  const onSecond = second.getByRole("table", { name: "The servers in this deployment" });
  await expect(onSecond.getByRole("row").nth(1)).toContainText("dev-server-2");
  await expect(onSecond.getByRole("row").nth(1)).toContainText("This server");
  await expect(onSecond.getByRole("row").nth(2)).toContainText("dev-serverDirectory home");
  await expect(onSecond.getByRole("row").nth(2)).toContainText("Reachable", { timeout: 20_000 });
  await checkScreen(second, info, "servers-second", secondWatched);

  if (!(await page.getByRole("navigation", { name: "Main menu" }).isVisible())) await logIn(page, "ada");
  await openServers(page);
  const onFirst = page.getByRole("table", { name: "The servers in this deployment" });
  await expect(onFirst.getByRole("row").nth(1)).toContainText("dev-serverDirectory home");
  await expect(onFirst.getByRole("row").nth(2)).toContainText("Run by dev-server-2");
  await expect(onFirst.getByRole("row").nth(2)).toContainText(", by dev-server-2");
  await expect(onFirst.getByRole("row").nth(2).getByRole("button", { name: "Link: dev-server-2", exact: true })).toHaveCount(0);
  await checkScreen(page, info, "servers", watched);
  await second.context().close();
});

test("a database of the first server is added to the second, whose copy follows its home", async ({ page, browser }, info) => {
  // A database of its own, so the other tests' counts of the first server's databases stay as they are.
  const NAME = "Shared notes";
  await logIn(page, "ada");
  await page.evaluate(async (name) => {
    const list = (await (await fetch("/api/v0/databases")).json()) as { databases: { name: string }[] };
    if (!list.databases.some((database) => database.name === name)) {
      await fetch("/api/v0/databases", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    }
  }, NAME);
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  // The second server syncs now, so its catalog has the new database.
  await second.evaluate(async () => {
    const servers = (await (await fetch("/api/v0/server/servers")).json()) as { servers: { serverId: string; self: boolean }[] };
    const first = servers.servers.find((server) => !server.self);
    if (first !== undefined) await fetch(`/api/v0/server/servers/${first.serverId}/sync`, { method: "POST" });
  });
  await second.reload();
  const table = second.getByRole("table");
  const row = table.getByRole("row").filter({ has: second.getByText(NAME, { exact: true }) });
  await expect(row).toBeVisible();
  const add = row.getByRole("button", { name: `Add to this server: ${NAME}` });
  if (await add.isVisible()) {
    await expect(row).toContainText("Elsewhere: dev-server");
    await checkScreen(second, info, "databases-elsewhere", watched);
    await add.click();
    const dialog = second.getByRole("alertdialog", { name: `Add "${NAME}" to this server?` });
    await dialog.getByRole("button", { name: "Add" }).click();
    await expect(second.getByRole("status").filter({ hasText: `Added "${NAME}" to this server.` })).toBeVisible();
  }
  await expect(row).toContainText("Here");
  await checkScreen(second, info, "databases-here", watched);
  await row.getByRole("link", { name: NAME }).click();
  await second.getByRole("link", { name: "Replicas" }).click();
  await expect(second.getByText(/^Home: dev-server/)).toBeVisible();
  await expect(second.getByRole("heading", { name: "Servers", level: 3 })).toBeVisible();
  // Each replica named after the server that holds it.
  await expect(second.getByRole("table", { name: "The replicas" }).getByRole("row").filter({ hasText: "on dev-server" })).toHaveCount(1);
  // The home keeps its copy: no Remove for it, and no raw Retire for a copy another server holds.
  await expect(second.getByText("The home: to remove it from dev-server, move the home to another server first.")).toBeVisible();
  await expect(second.getByRole("button", { name: "Remove from dev-server…" })).toHaveCount(0);
  const homeCopy = second.getByRole("table", { name: "The replicas" }).getByRole("row").filter({ hasText: "on dev-server" });
  await expect(homeCopy).toContainText("dev-server's copy, the home's");
  await expect(homeCopy.getByRole("button")).toHaveCount(0);
  await checkScreen(second, info, "replicas-second", watched);
  await second.getByRole("link", { name: "Access" }).click();
  await expect(second.getByText(/Access lists are changed only on the database's home server/)).toBeVisible();
  // Read-only: nothing to tick, add, save or discard.
  const grid = second.getByRole("table", { name: /who may do what/i });
  await expect(grid.getByRole("checkbox").first()).toBeDisabled();
  for (const box of await grid.getByRole("checkbox").all()) await expect(box).toBeDisabled();
  await expect(second.getByRole("button", { name: "Save access" })).toHaveCount(0);
  await expect(second.getByRole("button", { name: "Discard changes" })).toHaveCount(0);
  await expect(second.getByText(/^Add person:/)).toHaveCount(0);
  await checkScreen(second, info, "access-second", watched);
  await second.context().close();
});
