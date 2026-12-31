// How a server stands with the others: days left for the database the two
// dev servers share, a database other servers hold in a backup set (a new
// replica, then recover, instead of Restore), changes waiting for a first sync,
// rounds that keep failing, and a stale replica that gets a new replica. The dev
// servers can't be made to wait, fail or go stale on demand, so for those
// the replies are written here (page.route) and nothing is confirmed; the
// rest is real. Runs after servers.spec.ts, which shares "Shared notes".

import { expect, test, type Page, type Route } from "@playwright/test";
import { checkScreen, logIn, logInSecond, openMenu, openServers, secondPage, watch } from "./helpers.ts";

const SHARED = "Shared notes";

/** Changes the JSON of the replies to one path, as they come. */
async function rewrite(page: Page, path: RegExp, change: (body: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  await page.route(
    (url) => path.test(url.pathname),
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      await route.fulfill({ response, json: change((await response.json()) as Record<string, unknown>) });
    },
  );
}

async function openShared(page: Page): Promise<string> {
  await (await openMenu(page)).getByRole("link", { name: "Databases" }).click();
  await page.getByRole("link", { name: SHARED, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: SHARED })).toBeVisible();
  return decodeURIComponent(new URL(page.url()).pathname.split("/")[2] ?? "");
}

test("the second server shows the days left for the database the two share", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  await openServers(second);
  const first = second.getByRole("table", { name: "The servers in this deployment" }).getByRole("row").nth(2);
  await expect(first).toContainText("dev-server");
  await expect(first).toContainText(/\d+ days left/);
  await checkScreen(second, info, "servers-days-left", watched);
  await second.context().close();
});

test("a database other servers hold gets a new replica, then is recovered, instead of being restored", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await (await openMenu(page)).getByRole("link", { name: "Backups" }).click();
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByRole("status")).toContainText(/^Backed up: /);
  const sets = page.getByRole("region", { name: "The backup sets, scrollable" });
  await sets.getByRole("row").nth(1).getByRole("button", { name: /^Restore from / }).click();
  const panel = page.getByRole("region", { name: /^Restore from / });
  const row = panel.getByRole("row").filter({ hasText: SHARED });
  await expect(row.getByRole("button", { name: `Restore ${SHARED}` })).toHaveCount(0);
  await row.getByRole("button", { name: `Get a new replica, then recover: ${SHARED}` }).click();
  const dialog = page.getByRole("alertdialog", { name: new RegExp(`^Get a new replica of "${SHARED}", then recover from `) });
  await expect(dialog).toContainText(`dev-server-2 holds "${SHARED}" too.`);
  await checkScreen(page, info, "backups-new-replica", watched);
  await dialog.getByRole("button", { name: "Cancel" }).click();
});

test("the Servers page says what waits for a first sync, and when a failing server is tried next", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  await rewrite(second, /^\/api\/v0\/server\/servers$/, (view) => {
    const servers = (view["servers"] as Record<string, unknown>[]).map((server) => {
      if (server["self"] === true) return server;
      const links = (server["links"] as Record<string, unknown>[]).map((link) =>
        link["runHere"] === true && link["sync"] !== null
          ? {
              ...link,
              sync: {
                ...(link["sync"] as Record<string, unknown>),
                reachable: false,
                error: { failure: "unreachable", code: null, message: "dev-server can't be reached: connection refused" },
                failures: 3,
                nextAt: new Date(Date.now() + 4 * 60_000).toISOString(),
              },
            }
          : link,
      );
      return { ...server, links, daysLeft: { days: 5, databaseId: "x", name: SHARED } };
    });
    const directory = { databaseId: "directory", name: "Directory", directory: true, holders: [] };
    return { ...view, servers, writesHeld: [directory, { databaseId: "shared", name: SHARED, directory: false, holders: [] }] };
  });
  await openServers(second);
  await expect(second.getByText(`Changes to people and invitations (the directory) and "${SHARED}" wait until this server has synced`)).toBeVisible();
  const first = second.getByRole("table", { name: "The servers in this deployment" }).getByRole("row").nth(2);
  await expect(first).toContainText("3 rounds failed in a row: the next runs by itself");
  await expect(first.getByText("5 days left")).toHaveClass("badge red");
  await checkScreen(second, info, "servers-held-failing", watched);
  await second.getByRole("button", { name: "Take changes now…" }).click();
  const dialog = second.getByRole("alertdialog", { name: "Take changes now, before a first sync?" });
  await expect(dialog).toContainText("This is logged with your name.");
  await checkScreen(second, info, "servers-take-changes", watched);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await second.context().close();
});

test("a database the server can't check takes no changes until a sync, and a stale replica offers a new replica", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  let change: (database: Record<string, unknown>) => Record<string, unknown> = (database) => ({ ...database, syncPending: true });
  await rewrite(second, /^\/api\/v0\/databases\/[^/]+$/, (database) => change(database));
  await openShared(second);
  await expect(second.getByText("Waiting for a sync.")).toBeVisible();
  await expect(second.getByRole("link", { name: "New document" })).toHaveCount(0);
  await checkScreen(second, info, "database-sync-pending", watched);

  change = (database) => ({ ...database, state: "stale" });
  await second.reload();
  await expect(second.getByText("This replica is stale.")).toBeVisible();
  await second.getByRole("button", { name: "Get a new replica from dev-server…" }).click();
  const dialog = second.getByRole("alertdialog", { name: "Get a new replica from dev-server?" });
  await expect(dialog).toContainText("If this replica can join dev-server again, it does, and keeps all it holds.");
  await checkScreen(second, info, "database-stale-new-replica", watched);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await second.context().close();
});

test("an old file put back shows on the database's page and on Server status, with what works and what to do", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  const old = { noticedAt: "2026-12-30T14:02:00.000Z", found: "data", fileChangeAt: "2026-12-28T09:15:00.000Z", lastKnownAt: "2026-12-30T13:58:00.000Z", newReplicaAt: null as string | null, replaced: null as string | null };
  let change: (database: Record<string, unknown>) => Record<string, unknown> = (database) => ({ ...database, oldFile: old });
  await rewrite(second, /^\/api\/v0\/databases\/[^/]+$/, (database) => change(database));
  const id = await openShared(second);
  await expect(second.getByText("An old file of this database was put back.")).toBeVisible();
  await expect(second.getByRole("link", { name: "New document" })).toBeVisible();
  await expect(second.getByRole("button", { name: "Bring it up to date" })).toBeVisible();
  await checkScreen(second, info, "database-old-file", watched);

  change = (database) => ({ ...database, oldFile: old, newReplica: { from: "x", fromName: "dev-server", requestedAt: "2026-12-30T14:20:00.000Z" } });
  await second.reload();
  await expect(second.getByText("The old file of this database is being brought up to date.")).toBeVisible();
  await expect(second.getByRole("button", { name: "Bring it up to date" })).toHaveCount(0);
  await checkScreen(second, info, "database-old-file-waiting", watched);

  change = (database) => ({ ...database, oldFile: { ...old, newReplicaAt: "2026-12-30T14:20:00.000Z", replaced: "x" } });
  await second.reload();
  await expect(second.getByText("One step left after an old file was put back.")).toBeVisible();
  await checkScreen(second, info, "database-old-file-new-replica", watched);

  change = (database) => ({ ...database, oldFile: old, otherHolders: [] });
  await second.reload();
  await expect(second.getByText(/^Everything works\. If there is a backup/)).toBeVisible();
  await expect(second.getByRole("button", { name: "Done with the old file" })).toBeVisible();
  await checkScreen(second, info, "database-old-file-alone", watched);

  let refused = false;
  await rewrite(second, /^\/api\/v0\/server\/status$/, (status) => ({
    ...status,
    databases: {
      ...(status["databases"] as Record<string, unknown>),
      oldFiles: [{ databaseId: id, name: SHARED, shared: true, oldFile: refused ? { ...old, found: "backups" } : old }],
      rewound: refused ? [] : [{ databaseId: "x", name: "Ledger" }],
      directoryWentBack: refused,
    },
    bookmarks: { dataProblem: null, inBackups: true, backupsProblem: refused ? null : "it is read only", unchecked: [] },
  }));
  await (await openMenu(second)).getByRole("link", { name: "Status" }).click();
  await expect(second.getByRole("region", { name: "Needs attention" })).toContainText(`${SHARED}: an old file of this database was put back.`);
  await checkScreen(second, info, "status-old-files", watched);
  refused = true;
  await second.reload();
  await expect(second.getByRole("region", { name: "Needs attention" })).toContainText("whole data folder was put back as it was earlier");
  await checkScreen(second, info, "status-data-folder-back", watched);
  await second.context().close();
});

test("what a sync can't settle is told: two versions of a document, and other access lists", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  await rewrite(second, /^\/api\/v0\/databases\/[^/]+\/backups$/, (backups) => ({ ...backups, suspects: 1, sameClock: 1 }));
  let why = "joined";
  await second.route(
    (url) => /\/access-differences$/.test(url.pathname),
    async (route) => {
      const acl = (await (await second.request.get(route.request().url().replace("access-differences", "acl"))).json()) as Record<string, string[]>;
      const { admins, creators, writers, noAccess } = acl;
      await route.fulfill({ json: { differences: [{ why, from: "x", fromName: "dev-server", at: "2026-12-30T14:20:00.000Z", lists: { admins, creators, writers, noAccess, readers: ["*"] } }] } });
    },
  );
  await openShared(second);
  await expect(second.getByText("One document has two versions that a sync can't choose between.")).toBeVisible();
  await expect(second.getByText("The old file put back here had other access lists.")).toBeVisible();
  await expect(second.getByText(/^Reader: only in the old file, everyone who logs in/)).toBeVisible();
  await checkScreen(second, info, "database-differences", watched);
  why = "synced";
  await second.reload();
  await expect(second.getByText(/^dev-server has other access lists than this server/)).toBeVisible();
  await checkScreen(second, info, "database-access-synced", watched);
  await second.context().close();
});

test("When a server is lost shows the databases at risk, the replicas here, and what losing each server would mean", async ({ browser }, info) => {
  const second = await secondPage(browser);
  const watched = await watch(second);
  await logInSecond(second);
  await openServers(second);
  await second.getByRole("link", { name: "When a server is lost" }).click();
  await expect(second.getByRole("heading", { level: 1, name: "When a server is lost" })).toBeVisible();
  const here = second.getByRole("table", { name: "The databases this server holds, and the other servers that hold them" });
  await expect(here.getByRole("row").filter({ hasText: SHARED })).toContainText("dev-server");
  const losing = second.getByRole("table", { name: "What losing each other server would mean" });
  await expect(losing.getByRole("row").filter({ hasText: "dev-server" })).toBeVisible();
  await checkScreen(second, info, "servers-lost", watched);

  await here.getByRole("button", { name: `Get a new replica: ${SHARED}` }).click();
  const dialog = second.getByRole("alertdialog", { name: `Get a new replica of "${SHARED}"?` });
  await expect(dialog).toContainText("If this server's replica can join dev-server again, it does, and keeps all it holds.");
  await checkScreen(second, info, "servers-lost-new-replica", watched);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await second.context().close();
});
