// A database's Backups tab, its suspects, the banner of a replica that takes no
// changes, and retiring a replica. The dev server's "Field notes" (three
// suspects waiting), "Put back" (one), "Retired replica" and "Spare replicas" are only looked at,
// except that each project retires its own spare replica; a test that restores
// and decides suspects does so on a database it makes itself.

import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { checkScreen, logIn, openMenu, unique, watch } from "./helpers.ts";

async function openDatabase(page: Page, name: string) {
  await (await openMenu(page)).getByRole("link", { name: "Databases" }).click();
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

async function openTab(page: Page, tab: "Documents" | "Replicas" | "Backups" | "Settings") {
  await page.getByRole("navigation", { name: "Database" }).getByRole("link", { name: new RegExp(`^${tab}`) }).click();
  await expect(page.getByRole("heading", { level: 2, name: tab === "Settings" ? "Database settings" : tab })).toBeVisible();
}

/** A change through the API, from the page's own origin, as the person logged in. */
async function send(page: Page, method: "POST" | "PUT", path: string, body: unknown, headers: Record<string, string> = {}) {
  const origin = new URL(page.url()).origin;
  const response = await page.request.fetch(path, { method, data: body, headers: { origin, "content-type": "application/json", ...headers } });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.status() === 204 ? undefined : await response.json();
}

/**
 * A database of the test's own with two notes, backed up, then changed:
 * "Kept" changed, "Later" added. Returns the set it was backed up in.
 */
async function backedUpThenChanged(page: Page, info: TestInfo): Promise<string> {
  const name = unique(info, "Recovered");
  await page.getByRole("button", { name: "New database" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/databases\/[^/]+\/documents$/);
  const databaseId = decodeURIComponent(new URL(page.url()).pathname.split("/")[2] ?? "");
  const base = `/api/v0/databases/${databaseId}`;
  const kept = await send(page, "POST", `${base}/documents`, { content: { title: "Kept", state: "before" } });
  await send(page, "POST", `${base}/documents`, { content: { title: "Steady" } });
  const started = await send(page, "POST", "/api/v0/server/backups", undefined);
  await expect.poll(async () => (await (await page.request.get("/api/v0/server/backups")).json()).running, { timeout: 20_000 }).toBe(false);
  expect(started.name).toBeTruthy();
  await send(page, "PUT", `${base}/documents/${kept.id}`, { content: { title: "Kept", state: "after" } }, { "if-match": `"${kept.version}"` });
  await send(page, "POST", `${base}/documents`, { content: { title: "Later" } });
  await page.reload();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  return started.name as string;
}

test("the Backups tab lists the backups, the file a restore replaced, and the suspects waiting", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openDatabase(page, "Field notes");
  const tabs = page.getByRole("navigation", { name: "Database" });
  await expect(tabs.getByLabel("3 suspects waiting")).toBeVisible();
  await openTab(page, "Backups");
  await expect(page.getByRole("region", { name: "Backups in the backup sets, scrollable" }).getByRole("row")).not.toHaveCount(1);
  await expect(page.getByRole("region", { name: "Files replaced by a restore, scrollable" }).getByRole("row")).toHaveCount(2);
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(3);
  await expect(page.getByText("Changed in both")).toBeVisible();
  await expect(page.getByText("Not here")).toBeVisible();
  await expect(page.getByText("Deleted there")).toBeVisible();
  const fence = cards.filter({ hasText: "Fence by the gate" });
  await expect(fence.getByRole("row").filter({ hasText: "state" })).toContainText("needs paint");
  await expect(fence.getByRole("row").filter({ hasText: "state" })).toContainText("painted");
  await checkScreen(page, info, "database-backups", watched);
});

test("restore, then recover from the file it replaced, then accept one suspect and discard the other", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  // Other projects back up meanwhile: the set to restore is the one made before the changes.
  const set = await backedUpThenChanged(page, info);
  await openTab(page, "Backups");
  await page.getByRole("region", { name: "Backups in the backup sets, scrollable" }).getByRole("button", { name: `Restore from ${set}` }).click();
  const restore = page.getByRole("alertdialog");
  await expect(restore).toContainText("its access lists go back to how they were then too");
  await restore.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Restored / })).toBeVisible();

  const replaced = page.getByRole("region", { name: "Files replaced by a restore, scrollable" });
  await replaced.getByRole("button", { name: /^Recover from this file: the file replaced/ }).click();
  await checkScreen(page, info, "database-backups-recover-ask", watched);
  await page.getByRole("alertdialog").getByRole("button", { name: "Recover", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Found 2 versions only the file replaced/ })).toBeVisible();
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(2);
  await checkScreen(page, info, "database-backups-suspects", watched);

  const kept = cards.filter({ hasText: "Changed in both" });
  await kept.getByRole("button", { name: "Accept", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Accept", exact: true }).click();
  await expect(cards).toHaveCount(1);
  const later = cards.filter({ hasText: "Not here" });
  await later.getByRole("button", { name: "Discard" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByText(/^None waiting/)).toBeVisible();
  await checkScreen(page, info, "database-backups-decided", watched);

  // The accepted version is the document now; the discarded one never came back.
  await openTab(page, "Documents");
  await expect(page.getByRole("link", { name: "Kept", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Later", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Kept", exact: true }).click();
  await expect(page.locator(`input[value="after"]`)).toBeVisible();
});

test("a change made on a replica that went back is a suspect, shown beside the version here under the same clock", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openDatabase(page, "Put back");
  await openTab(page, "Backups");
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(1);
  await expect(cards.getByText("Changed in both")).toBeVisible();
  await expect(cards.getByText("The old file changed the document in a way this replica never saw.")).toBeVisible();
  const where = cards.getByRole("row").filter({ hasText: "where" });
  await expect(where.getByRole("cell")).toHaveText(["lent to Bob", "in the garage"]);
  await expect(where.getByText("differs")).toBeVisible();
  await checkScreen(page, info, "database-backups-put-back", watched);

  // The same two as a sync would bring them, which this server alone can't: the reply is written here.
  await page.route(
    (url) => /\/suspects$/.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const { suspects, next } = (await response.json()) as { suspects: Record<string, unknown>[]; next: null };
      await route.fulfill({ response, json: { suspects: suspects.map((suspect) => ({ ...suspect, sameClock: true, fromName: "office-2" })), next } });
    },
  );
  await page.reload();
  await expect(cards.getByText("Two versions")).toBeVisible();
  await expect(cards.getByRole("button", { name: "Keep the one here" })).toBeVisible();
  await checkScreen(page, info, "database-two-versions", watched);
});

test("a retired replica has a banner on every tab, and nothing there changes it", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await (await openMenu(page)).getByRole("link", { name: "Databases" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Retired replica" })).toContainText("Retired: read-only for good");
  await checkScreen(page, info, "databases-states", watched);
  await page.getByRole("link", { name: "Retired replica", exact: true }).click();
  const banner = page.getByText(/^This replica is retired\./);
  await expect(banner).toBeVisible();
  await expect(page.getByRole("link", { name: "New document" })).toHaveCount(0);
  await checkScreen(page, info, "database-retired", watched);
  await openTab(page, "Replicas");
  await expect(banner).toBeVisible();
  const mine = page.getByRole("table", { name: "The replicas" }).getByRole("row").filter({ hasText: "(this replica)" });
  await expect(mine.getByRole("cell").first()).toHaveText("Retired");
});

test("Replicas retires another replica after asking, and warns about one that introduced others", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openDatabase(page, "Spare replicas");
  await openTab(page, "Replicas");
  await page.getByRole("button", { name: "Retire hub" }).click();
  const hub = page.getByRole("alertdialog", { name: "Retire hub?" });
  await expect(hub).toContainText("It introduced another replica (leaf)");
  await checkScreen(page, info, "replicas-retire-ask", watched);
  await hub.getByRole("button", { name: "Cancel" }).click();

  const mine = info.project.name;
  const row = page.getByRole("table", { name: "The replicas" }).getByRole("row").filter({ hasText: mine });
  await row.getByRole("button", { name: `Retire ${mine}` }).click();
  await page.getByRole("alertdialog", { name: `Retire ${mine}?` }).getByRole("button", { name: "Retire", exact: true }).click();
  await expect(page.getByText(`Retired ${mine}. This replica refuses its changes from now on.`)).toBeVisible();
  await expect(row.getByRole("cell").first()).toHaveText("Retired");
  await expect(row.getByRole("button")).toHaveCount(0);
  await checkScreen(page, info, "replicas-retired", watched);
});

test("Settings shows the file's size and the free space in it", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openDatabase(page, "Paging");
  await openTab(page, "Settings");
  await expect(page.getByText("File size")).toBeVisible();
  await expect(page.getByText("Free space in the file")).toBeVisible();
  await expect(page.getByText(/Maintenance compacts the file when at least a quarter of it/)).toBeVisible();
  await checkScreen(page, info, "database-settings-space", watched);
});
