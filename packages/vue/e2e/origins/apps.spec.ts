// An app on another address than the server, of the same site: the person
// signs in from the app and comes back to it signed in, reads and saves
// through the app's client with the session cookie, meets someone saving
// first, and signs out back to the app. Then what must fail: an address of
// the same site the server doesn't list, a way back to it after login or
// logout, an app on another site, and an address taken off the list.

import { docPath, screen, unique } from "../helpers.ts";
import { addressBookAt, answered, call, expect, postForm, sessionCookie, signInFrom, signInOnServer, test } from "./fixture.ts";

interface Address {
  city: string;
  zip: string;
  notes: string;
}

test("signs in from the app, saves through it, and signs out back to it", async ({ browser, page, origins }, info) => {
  await signInFrom(page, `${origins.app}/`, "ada");
  // The session cookie is the server's: the app's own address has none.
  expect(await sessionCookie(page, origins.server)).toBeDefined();
  expect(await sessionCookie(page, origins.app)).toBeUndefined();
  if (origins.scheme === "https") {
    expect((await page.context().cookies(origins.server)).map((cookie) => cookie.name)).toContain("__Host-cromdb-session");
  }

  // A database is made on the server's own pages: the server-admin routes are never open to apps.
  expect(await answered(page, `${origins.server}/api/v0/server/settings`)).toBe(false);
  const admin = await (await browser.newContext()).newPage();
  await signInOnServer(admin, origins.server, "ada");
  const db = await addressBookAt(admin, origins.server, unique(info, "Two origins"));
  await admin.context().close();
  const made = await call<{ id: string; version: string }>(page, "POST", `${origins.server}/api/v0/databases/${db}/documents`, { content: { city: "Oslo", zip: "0150", notes: "first" } });
  expect(made.status).toBe(201);
  expect(made.etag).toBe(made.body.version);

  // Saved through the app's client, with If-Match from the ETag it read.
  await page.goto(docPath(db, made.body.id));
  await expect(page.getByLabel("Notes")).toHaveValue("first");
  await page.getByLabel("Notes").fill("saved from the app");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await screen(page, info, "origins-saved");

  // Someone saves first: the app's save is refused (412) and it says so.
  const read = await call<{ content: Address; version: string }>(page, "GET", `${origins.server}/api/v0/databases/${db}/documents/${made.body.id}`);
  expect(read.etag).toBe(read.body.version);
  const theirs = await call(page, "PUT", `${origins.server}/api/v0/databases/${db}/documents/${made.body.id}`, { content: { ...read.body.content, city: "Bergen" } }, read.body.version);
  expect(theirs.status).toBe(200);
  await page.getByLabel("Notes").fill("mine, after theirs");
  const refused = page.waitForResponse((response) => response.request().method() === "PUT" && response.status() === 412);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await refused;
  const stale = page.getByRole("region", { name: "Someone else saved first" });
  await expect(stale).toBeVisible();
  await expect(page.getByLabel("City")).toHaveValue("Bergen");
  await screen(page, info, "origins-saved-first");
  await stale.getByRole("button", { name: "Use my notes" }).click();
  await stale.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // Out through the login service's logout, and back to the same page of the app.
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(`${origins.app}${docPath(db, made.body.id)}`);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect(await sessionCookie(page, origins.server)).toBeUndefined();
  await screen(page, info, "origins-signed-out");
});

test("an address of the same site that isn't listed gets no answer, and can't sign the person out", async ({ page, origins }) => {
  await signInFrom(page, `${origins.app}/`, "ada");
  const unlisted = await page.context().newPage();
  await unlisted.goto(`${origins.unlisted}/`);
  // The browser sends the cookie (same site), but hands over no answer.
  expect(await answered(unlisted, `${origins.server}/api/v0/me`)).toBe(false);
  await expect(unlisted.getByText(/^Signed in as /)).toHaveCount(0);
  // A form needs no CORS, so the server itself refuses it.
  const logout = unlisted.waitForResponse((response) => response.url().startsWith(`${origins.server}/auth/logout`));
  await postForm(unlisted, `${origins.server}/auth/logout`);
  expect((await logout).status()).toBe(403);
  // Still signed in.
  expect((await call(page, "GET", `${origins.server}/api/v0/me`)).status).toBe(200);
});

test("a way back to an address that isn't listed ends at the server's home page", async ({ page, origins }) => {
  // After login.
  await page.goto(`${origins.server}/auth/login?returnTo=${encodeURIComponent(`${origins.unlisted}/notes`)}`);
  await page.getByRole("link", { name: /^Ada Admin/ }).click();
  await expect(page).toHaveURL((url) => url.origin === origins.server);
  // After logout, sent from the listed app.
  await page.goto(`${origins.app}/`);
  await expect(page.getByText(/^Signed in as /)).toBeVisible();
  await postForm(page, `${origins.server}/auth/logout?returnTo=${encodeURIComponent(`${origins.unlisted}/bye`)}`);
  await expect(page).toHaveURL((url) => url.origin === origins.server);
  expect(await sessionCookie(page, origins.server)).toBeUndefined();
});

test("an app on another site is told it can't use the server, without being sent to sign in", async ({ page, origins }, info) => {
  await signInFrom(page, `${origins.app}/`, "ada");
  const elsewhere = await page.context().newPage();
  const asked = elsewhere.waitForResponse((response) => response.url().startsWith(`${origins.server}/api/v0/me`));
  await elsewhere.goto(`${origins.otherSite}/`);
  expect((await asked).status()).toBe(401);
  await expect(elsewhere.getByRole("alert")).toHaveText("This app can't use CromDB from where it is served.");
  await expect(elsewhere.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);
  // The browser sent no cookie, and the answer says why.
  const me = await call<{ error: { code: string; details?: { reason?: string } } }>(elsewhere, "GET", `${origins.server}/api/v0/me`);
  expect(me.status).toBe(401);
  expect(me.body.error.details?.reason).toBe("CROSS_SITE");
  await expect(elsewhere).toHaveURL(`${origins.otherSite}/`);
  await screen(elsewhere, info, "origins-other-site");
});

test("an address taken off the list gets no answer at once, without a restart", async ({ browser, page, origins }) => {
  await signInFrom(page, `${origins.app}/`, "ada");
  // Ada changes the settings on the server's own pages: the server-admin routes are never open to apps.
  const admin = await (await browser.newContext()).newPage();
  await signInOnServer(admin, origins.server, "ada");
  const settings = `${origins.server}/api/v0/server/settings`;
  const setOrigins = async (list: string[]) => {
    const read = await call<{ saved: Record<string, unknown> }>(admin, "GET", settings);
    expect(read.status).toBe(200);
    expect((await call(admin, "PUT", settings, { ...read.body.saved, allowedOrigins: list }, read.etag ?? "")).status).toBe(200);
  };
  try {
    await setOrigins([origins.otherSite]);
    expect(await answered(page, `${origins.server}/api/v0/me`)).toBe(false);
  } finally {
    await setOrigins([origins.app, origins.otherSite]);
  }
  expect((await call(page, "GET", `${origins.server}/api/v0/me`)).status).toBe(200);
  await admin.context().close();
});
