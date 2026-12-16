// The server pages: Settings, Backups, Status and Servers, as Ada, the
// server admin.
// The dev server is one for every test, so a test that saves settings puts
// them back before it ends (the server's name too, which the sign-in screen
// shows). The dev server can't restart itself (nothing would start it
// again), so the settings page asks for a restart instead of offering
// Restart now.

import { expect, test, type Page } from "@playwright/test";
import { checkScreen, logIn, openMenu, unique, watch } from "./helpers.ts";

async function openPage(page: Page, link: "Settings" | "Backups" | "Status" | "Servers", heading: string) {
  await (await openMenu(page)).getByRole("link", { name: link }).click();
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
}

const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });

async function saveSettings(page: Page) {
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Saved\./ })).toBeVisible();
}

test("Settings shows every group, with the restart ones tagged and the secret never shown", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  for (const group of ["General", "Network and HTTPS", "Login", "Apps on other addresses", "Sessions", "Maintenance"]) {
    await expect(page.getByRole("group", { name: group })).toBeVisible();
  }
  await expect(field(page, "Server name")).toHaveValue("dev-server");
  await expect(page.getByText("Public address restart")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Off (plain HTTP, trusted networks only)" })).toBeChecked();
  await expect(page.getByText("Set (never shown)")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Nightly maintenance at" })).toHaveValue("3");
  await expect(page.getByText(/^Last run: Today, /)).toBeVisible();
  await checkScreen(page, info, "server-settings", watched);
});

test("Settings saves a live setting at once and keeps a restart one for the next start", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  const clientId = field(page, "Client ID restart");
  const was = await clientId.inputValue();
  await field(page, "Longest session (days)").fill("8");
  await clientId.fill(`${was}-next`);
  await saveSettings(page);
  await expect(page.getByText(`Saved, waiting for a restart. Running now: ${was}.`)).toBeVisible();
  await expect(page.getByText(/restart the server to apply them/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Restart now" })).toHaveCount(0);
  await checkScreen(page, info, "server-settings-waiting", watched);
  await page.reload();
  await expect(field(page, "Longest session (days)")).toHaveValue("8");
  // Back as they were, for the other tests.
  await field(page, "Longest session (days)").fill("7");
  await clientId.fill(was);
  await saveSettings(page);
  await expect(page.getByText(/^Saved, waiting for a restart/)).toHaveCount(0);
});

test("Settings shows a new server name in the header at once, and puts it back", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  const header = page.getByRole("banner");
  await expect(header).toContainText("Server: dev-server");
  await field(page, "Server name").fill("dev-server-renamed");
  await saveSettings(page);
  await expect(header).toContainText("Server: dev-server-renamed");
  await checkScreen(page, info, "server-settings-renamed", watched);
  // Back as it was: the sign-in screen and the other tests show it.
  await field(page, "Server name").fill("dev-server");
  await saveSettings(page);
  await expect(header).toContainText("Server: dev-server");
  await expect(header).not.toContainText("renamed");
});

test("Settings says what is wrong at the setting, from the page and from the server", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  await field(page, "Log out after idle (minutes)").fill("2");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Give a whole number from 5 to 43200.")).toBeVisible();
  await field(page, "Log out after idle (minutes)").fill("720");
  await field(page, "Time zone").fill("Mars/Base");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText(/maintenanceTimeZone must be an IANA time zone/)).toBeVisible();
  await expect(field(page, "Time zone")).toHaveAttribute("aria-invalid", "true");
  // The browser logs the 400 that refused it; it's expected here.
  watched.problems.splice(0);
  await checkScreen(page, info, "server-settings-problem", watched);
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(field(page, "Time zone")).toHaveValue("");
});

test("Settings lists apps on other addresses, with the server's warnings, in effect at once", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  const card = page.getByRole("group", { name: "Apps on other addresses" });
  await expect(card).toContainText("No apps listed.");
  await expect(card).not.toContainText("restart");
  await expect(card).toContainText("List only apps you run and trust, served over https.");
  await expect(card).toContainText("works under that one address only");
  // Add moves to the new field; typing there needs no mouse.
  await card.getByRole("button", { name: "Add an app" }).click();
  await expect(card.getByRole("textbox", { name: "App address 1" })).toBeFocused();
  await page.keyboard.type("HTTP://127.0.0.1:5173/");
  await card.getByRole("button", { name: "Add an app" }).click();
  await expect(card.getByRole("textbox", { name: "App address 2" })).toBeFocused();
  await page.keyboard.type("http://shop.example:3000");
  await saveSettings(page);
  // Saved as browsers send it, with the warnings under the address they are about.
  await expect(card.getByRole("textbox", { name: "App address 1" })).toHaveValue("http://127.0.0.1:5173");
  const shop = card.getByRole("textbox", { name: "App address 2" });
  await expect(shop).toHaveAccessibleDescription(/plain http and leaves this machine.*another site than this server/);
  await expect(card).toContainText("Apps on other sites need API tokens");
  await checkScreen(page, info, "server-settings-apps", watched);
  // In effect at once: the server answers the listed app's preflight.
  const preflight = await page.request.fetch("/api/v0/me", { method: "OPTIONS", headers: { origin: "http://127.0.0.1:5173", "access-control-request-method": "GET" } });
  expect(preflight.headers()["access-control-allow-origin"]).toBe("http://127.0.0.1:5173");
  // Remove takes focus to the next address, then to Add; back as it was for the other tests.
  await card.getByRole("button", { name: "Remove http://127.0.0.1:5173" }).click();
  await expect(card.getByRole("textbox", { name: "App address 1" })).toBeFocused();
  await expect(card.getByRole("textbox", { name: "App address 1" })).toHaveValue("http://shop.example:3000");
  await card.getByRole("button", { name: "Remove http://shop.example:3000" }).click();
  await expect(card.getByRole("button", { name: "Add an app" })).toBeFocused();
  await saveSettings(page);
  await expect(card).toContainText("No apps listed.");
});

test("Settings shows a refused app address at its row, and the limit of 50", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  const card = page.getByRole("group", { name: "Apps on other addresses" });
  const add = card.getByRole("button", { name: "Add an app" });
  for (const [index, text] of ["https://app.example.org", "", "https://app.example.org/notes"].entries()) {
    await add.click();
    await expect(card.getByRole("textbox", { name: `App address ${index + 1}` })).toBeFocused();
    await page.keyboard.type(text);
  }
  await page.getByRole("button", { name: "Save settings" }).click();
  // The empty row is left out, so the refused address is still the third row.
  const third = card.getByRole("textbox", { name: "App address 3" });
  await expect(third).toHaveAttribute("aria-invalid", "true");
  await expect(third).toHaveAccessibleDescription(/must be only the scheme, host and port/);
  await expect(card.getByRole("textbox", { name: "App address 1" })).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText("an app's address can't be used");
  watched.problems.splice(0);
  await checkScreen(page, info, "server-settings-apps-problem", watched);
  await third.fill(new URL(page.url()).origin);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(third).toHaveAccessibleDescription(/this server's own address, which is always allowed/);
  watched.problems.splice(0);
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(card).toContainText("No apps listed.");
  // At 50 rows, Add stops and says why.
  for (let i = 0; i < 50; i += 1) await add.click();
  await expect(add).toBeDisabled();
  await expect(card).toContainText("At most 50 addresses. Remove one to add another.");
  await checkScreen(page, info, "server-settings-apps-full", watched);
  await page.getByRole("button", { name: "Discard changes" }).click();
});

test("Settings asks before saving a plain http address that leaves the machine", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  await field(page, "Public address restart").fill("http://cromdb.example.com");
  await page.getByRole("button", { name: "Save settings" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Use plain HTTP?" });
  await expect(dialog).toContainText("unencrypted");
  watched.problems.splice(0);
  await checkScreen(page, info, "server-settings-plain-http", watched);
  await dialog.getByRole("button", { name: "Go back" }).click();
  await page.getByRole("button", { name: "Discard changes" }).click();
});

test("Settings shows the certificate files when the server serves HTTPS itself", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  await page.getByRole("radio", { name: "Served by this server" }).check();
  await expect(field(page, "Certificate file restart")).toBeVisible();
  await expect(field(page, "Key file restart")).toBeVisible();
  await checkScreen(page, info, "server-settings-https", watched);
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(field(page, "Certificate file restart")).toHaveCount(0);
});

test("the client secret is only ever written: Replace opens a password field", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  await page.getByRole("button", { name: "Replace the client secret" }).click();
  const secret = page.getByLabel("Client secret restart");
  await expect(secret).toHaveAttribute("type", "password");
  await checkScreen(page, info, "server-settings-secret", watched);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Set (never shown)")).toBeVisible();
  // Replaced: it waits for a restart. The dev server never restarts, so the secret it started with stays in use.
  await page.getByRole("button", { name: "Replace the client secret" }).click();
  await secret.fill("not-used-until-a-restart");
  await page.getByRole("button", { name: "Save secret" }).click();
  await expect(page.getByText("Replaced, waiting for a restart: the new client secret is used from the next start.")).toBeVisible();
  await expect(page.getByText(/Some are waiting for one: restart the server to apply them\./)).toBeVisible();
  await checkScreen(page, info, "server-settings-secret-waiting", watched);
});

test("Settings shows the listen address given at the start, read only", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Settings", "Server settings");
  // The dev server is started with --listen.
  const listen = field(page, "Listen address");
  await expect(listen).toHaveValue(/^127\.0\.0\.1:\d+$/);
  await expect(listen).toHaveAttribute("readonly", "");
  await expect(page.getByText("Set when the server was started (--listen), so this setting isn't used.")).toBeVisible();
  await listen.scrollIntoViewIfNeeded();
  await checkScreen(page, info, "server-settings-listen-fixed", watched);
});

test("Status shows the server, its databases and the last maintenance", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Status", "Server status");
  await expect(page.getByRole("region", { name: "Server", exact: true })).toContainText("dev-server");
  await expect(page.getByRole("region", { name: "Databases", exact: true })).toContainText(/\d+ available, 0 unavailable/);
  await expect(page.getByRole("region", { name: "Last maintenance", exact: true })).toContainText(/^Last maintenanceToday, /);
  const runs = page.getByRole("region", { name: "Maintenance by database", exact: true }).getByRole("row");
  await expect(runs.filter({ hasText: "the server database" })).toContainText("removed");
  await expect(runs.filter({ hasText: 'database "Sales tickets"' })).toBeVisible();
  await expect(page.getByRole("region", { name: "Last backup", exact: true })).toContainText(/^Last backupToday, /);
  await expect(page.getByRole("region", { name: "Storage", exact: true })).toContainText(/^StorageData: .+ free of .+Backups: .+ free of /);
  await checkScreen(page, info, "server-status", watched);
});

test("Backups lists the sets, and Back up now adds one", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Backups", "Backups");
  await expect(page.getByRole("region", { name: "Kept in", exact: true })).toContainText(/cromdb-admin-ui-e2e-backups/);
  const sets = page.getByRole("region", { name: "The backup sets, scrollable" }).getByRole("row");
  // The dev server's first maintenance made one; later sets may have pushed it out.
  await expect(sets.nth(1)).toBeVisible();
  await checkScreen(page, info, "server-backups", watched);
  await page.getByRole("button", { name: "Back up now" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText(/^Backed up: \d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z(-\d+)?, .+\.$/);
  const made = /^Backed up: (\S+),/.exec((await status.textContent()) ?? "")?.[1] ?? "";
  // The newest set is listed first; older ones beyond backupKeep are removed.
  await expect(sets.nth(1)).toContainText(made);
  await expect(sets.nth(1)).toContainText("Back up now");
  await checkScreen(page, info, "server-backups-made", watched);
});

test("Backups restores a database from a set, after asking", async ({ page }, info) => {
  // A database of its own, backed up here: restoring gives it a second
  // replica (the retired one), which other tests' databases mustn't get.
  const watched = await watch(page);
  await logIn(page, "ada");
  const name = unique(info, "Restored");
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.getByRole("button", { name: "New database" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
  await openPage(page, "Backups", "Backups");
  await page.getByRole("button", { name: "Back up now" }).click();
  await expect(page.getByRole("status")).toContainText(/^Backed up: /);
  const sets = page.getByRole("region", { name: "The backup sets, scrollable" });
  await sets.getByRole("row").nth(1).getByRole("button", { name: /^Restore from / }).click();
  const panel = page.getByRole("region", { name: /^Restore from / });
  const row = panel.getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("Yes");
  await checkScreen(page, info, "server-backups-restore-from", watched);
  await row.getByRole("button", { name: `Restore ${name}` }).click();
  const dialog = page.getByRole("alertdialog", { name: new RegExp(`^Restore "${literal}" from `) });
  await expect(dialog).toContainText("What was written to it since then won't be in it");
  await expect(dialog).toContainText("its access lists go back to how they were then too");
  await checkScreen(page, info, "server-backups-restore-ask", watched);
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText(new RegExp(`^Restored "${literal}" from .+\\. The file it replaced is kept as databases/replaced/.+ for 30 days\\.$`));
  await checkScreen(page, info, "server-backups-restored", watched);
  // The database is there and readable after the restore.
  await (await openMenu(page)).getByRole("link", { name: "Databases" }).click();
  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("the update check: off, then on in Settings, and Status shows the newer version", async ({ page }, info) => {
  const watched = await watch(page);
  await logIn(page, "ada");
  await openPage(page, "Status", "Server status");
  const updates = page.getByRole("region", { name: "Updates", exact: true });
  await expect(updates).toContainText("Update check is off. Turn it on in Settings.");
  await updates.scrollIntoViewIfNeeded();
  await checkScreen(page, info, "status-update-off", watched);

  await updates.getByRole("link", { name: "Settings" }).click();
  const group = page.getByRole("group", { name: "Updates" });
  await group.getByRole("checkbox", { name: "Tell me when a newer version is published" }).check();
  await group.scrollIntoViewIfNeeded();
  await checkScreen(page, info, "server-settings-updates", watched);
  await saveSettings(page);

  // The dev server's made-up tags (never GitHub) give the next minor version, checked two seconds after turning it on.
  await openPage(page, "Status", "Server status");
  await expect(async () => {
    await page.reload();
    await expect(updates).toContainText(/CromDB Server \d+\.\d+\.0 is available \(this server runs \d+\.\d+\.\d+\)/, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(updates.getByRole("link", { name: "What changed" })).toHaveAttribute("href", /^https:\/\/github\.com\/skaife\/cromdb\/blob\/server-v\d+\.\d+\.0\/packages\/server\/CHANGELOG\.md$/);
  await expect(updates.getByRole("listitem")).toHaveCount(4);
  await expect(updates).toContainText("Not using Docker? See the server README.");
  await updates.scrollIntoViewIfNeeded();
  await checkScreen(page, info, "status-update-available", watched);

  // Back off, for the other tests.
  await openPage(page, "Settings", "Server settings");
  await page.getByRole("checkbox", { name: "Tell me when a newer version is published" }).uncheck();
  await saveSettings(page);
  await openPage(page, "Status", "Server status");
  await expect(updates).toContainText("Update check is off.");
});

test("Status says when the update check found nothing newer, or couldn't reach GitHub", async ({ page }, info) => {
  // The dev server only ever finds a newer version, so these two replies are written here.
  const watched = await watch(page);
  await logIn(page, "ada");
  let reply: Record<string, unknown> = {};
  await page.route("**/api/v0/server/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), update: reply } });
  });
  for (const [name, update, text] of [
    ["status-update-current", { state: "current", checkedAt: new Date().toISOString(), latest: null, changesUrl: null }, /^UpdatesUp to date\. Last checked Today, .+\.$/],
    ["status-update-failed", { state: "failed", checkedAt: new Date().toISOString(), latest: null, changesUrl: null }, /^UpdatesLast checked Today, .+: could not reach GitHub\.$/],
  ] as const) {
    reply = update;
    await openPage(page, "Status", "Server status");
    const updates = page.getByRole("region", { name: "Updates", exact: true });
    await expect(updates).toHaveText(text);
    await updates.scrollIntoViewIfNeeded();
    await checkScreen(page, info, name, watched);
    await openPage(page, "Servers", "Servers");
  }
});

test("someone who isn't a server admin can't open the server pages", async ({ page }) => {
  const watched = await watch(page);
  await logIn(page, "bob", "/server/settings");
  await expect(page.getByRole("heading", { level: 1, name: "Server admins only" })).toBeVisible();
  await page.goto("/server/status");
  await expect(page.getByRole("heading", { level: 1, name: "Server admins only" })).toBeVisible();
  expect(watched.problems).toEqual([]);
});
