// Unsaved work kept in the tab: across a refresh (and the someone-saved-first
// state at load when the address moved on meanwhile), in-app navigation,
// a new address, a session that ended mid-edit, and a change made elsewhere.

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { addressBook, docPath, makeAddress, personIn, pickPerson, saveAddress, screen, unique } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

let ada: { context: BrowserContext; page: Page };
let bob: { context: BrowserContext; page: Page };
let db: string;

test.beforeAll(async ({ browser }, info) => {
  ada = await personIn(browser, "ada");
  bob = await personIn(browser, "bob");
  db = await addressBook(ada.page, unique(info, "Drafts"));
});

test.afterAll(async () => {
  await ada.context.close();
  await bob.context.close();
});

const city = (page: Page) => page.getByLabel("City");
const zip = (page: Page) => page.getByLabel("Zip");
const notes = (page: Page) => page.getByLabel("Notes");
const restored = (page: Page) => page.getByRole("status").filter({ hasText: "Unsaved changes restored" });

/** Waits until the tab has kept a draft (written 300 ms after the last change). */
async function draftKept(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("cromdb.draft.")).length))
    .toBeGreaterThan(0);
}

test("a refresh brings the unsaved changes back", async ({}, info) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(docPath(db, made.id));
  await city(ada.page).fill("Bergen");
  await notes(ada.page).fill("unsaved");
  await draftKept(ada.page);
  await ada.page.reload();
  await expect(restored(ada.page)).toBeVisible();
  await expect(city(ada.page)).toHaveValue("Bergen");
  await expect(zip(ada.page)).toHaveValue("5003");
  await expect(notes(ada.page)).toHaveValue("unsaved");
  await screen(ada.page, info, "restored");
  await ada.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ada.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(restored(ada.page)).toBeHidden();
  await ada.page.reload();
  await expect(notes(ada.page)).toHaveValue("unsaved");
  await expect(restored(ada.page)).toBeHidden();
});

test("a refresh after someone else saved starts the someone-saved-first state at once", async ({}, info) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(docPath(db, made.id));
  await city(ada.page).fill("Trondheim");
  await draftKept(ada.page);
  await saveAddress(bob.page, db, made.id, { notes: "Bob's note" });
  await ada.page.reload();
  await expect(restored(ada.page)).toBeVisible();
  const stale = ada.page.getByRole("region", { name: "Someone else saved first" });
  await expect(stale.getByRole("listitem")).toHaveText([/City: yours Trondheim, theirs Oslo/]);
  await expect(notes(ada.page)).toHaveValue("Bob's note");
  await screen(ada.page, info, "restored-someone-saved-first");
  await stale.getByRole("button", { name: "Use my city" }).click();
  await expect(zip(ada.page)).toHaveValue("7010");
  await ada.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ada.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
});

test("in-app navigation keeps the draft; Discard changes removes it", async ({}) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(docPath(db, made.id));
  await notes(ada.page).fill("half done");
  await ada.page.getByRole("link", { name: "Back to the list" }).click();
  await expect(ada.page.getByRole("heading", { name: "Addresses" })).toBeVisible();
  // Back by a link in the app, not a page load: the draft came from the tab's storage all the same.
  await ada.page.locator(`a[href$="/doc/${made.id}"]`).click();
  await expect(ada.page).toHaveURL(new RegExp(`/doc/${made.id}$`));
  await expect(restored(ada.page)).toBeVisible();
  await expect(notes(ada.page)).toHaveValue("half done");
  await ada.page.getByRole("button", { name: "Discard changes" }).click();
  await expect(notes(ada.page)).toHaveValue("first");
  await ada.page.getByRole("link", { name: "Back to the list" }).click();
  await ada.page.goBack();
  await expect(notes(ada.page)).toHaveValue("first");
  await expect(restored(ada.page)).toBeHidden();
});

test("a new address is kept too, until it is saved", async ({}) => {
  await ada.page.goto(`/${encodeURIComponent(db)}/new`);
  await city(ada.page).fill("Tromsø");
  await expect(zip(ada.page)).toHaveValue("9008");
  await draftKept(ada.page);
  await ada.page.reload();
  await expect(restored(ada.page)).toBeVisible();
  await expect(city(ada.page)).toHaveValue("Tromsø");
  await ada.page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(ada.page.getByRole("heading", { name: "Address", exact: true })).toBeVisible();
  await expect(city(ada.page)).toHaveValue("Tromsø");
  await ada.page.goto(`/${encodeURIComponent(db)}/new`);
  await expect(city(ada.page)).toHaveValue("");
  await expect(restored(ada.page)).toBeHidden();
});

test("a change made elsewhere is noticed while the address is open", async ({}, info) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(`${docPath(db, made.id)}?checkEvery=1`);
  await expect(notes(ada.page)).toHaveValue("first");
  await saveAddress(bob.page, db, made.id, { notes: "Bob's note" });
  const notice = ada.page.getByRole("alert").filter({ hasText: "Someone else changed this address." });
  await expect(notice).toBeVisible({ timeout: 10_000 });
  // The form isn't touched until the person asks.
  await expect(notes(ada.page)).toHaveValue("first");
  await screen(ada.page, info, "changed-elsewhere");
  await notice.getByRole("button", { name: "Load their version" }).click();
  await expect(notes(ada.page)).toHaveValue("Bob's note");
  await expect(notice).toBeHidden();
});

test("a session that ends mid-edit keeps the draft through signing in again", async ({ browser }, info) => {
  // A context of its own: this one's cookies are cleared.
  const own = await personIn(browser, "ada");
  try {
    const made = await makeAddress(own.page, db, { city: "Oslo", zip: "0150", notes: "first" });
    await own.page.goto(docPath(db, made.id));
    await notes(own.page).fill("typed before the session ended");
    await own.context.clearCookies();
    await own.page.getByRole("button", { name: "Save", exact: true }).click();
    const ended = own.page.getByRole("alert").filter({ hasText: "Your session ended" });
    await expect(ended).toBeVisible();
    await expect(notes(own.page)).toHaveValue("typed before the session ended");
    await screen(own.page, info, "session-ended");
    await ended.getByRole("button", { name: "Sign in again" }).click();
    await pickPerson(own.page, "ada");
    await expect(own.page).toHaveURL(new RegExp(`/doc/${made.id}$`));
    await expect(restored(own.page)).toBeVisible();
    await expect(notes(own.page)).toHaveValue("typed before the session ended");
    await own.page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(own.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  } finally {
    await own.context.close();
  }
});
