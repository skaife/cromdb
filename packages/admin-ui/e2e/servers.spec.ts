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
