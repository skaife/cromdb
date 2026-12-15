// Editing an address as two people at once: saving, someone else saving
// first (with a field put back and the computed zip following it, then a
// second time), and an address deleted under someone editing it.

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { addressBook, deleteAddress, docPath, makeAddress, personIn, screen, unique } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

let ada: { context: BrowserContext; page: Page };
let bob: { context: BrowserContext; page: Page };
let db: string;

test.beforeAll(async ({ browser }, info) => {
  ada = await personIn(browser, "ada");
  bob = await personIn(browser, "bob");
  db = await addressBook(ada.page, unique(info, "Editing"));
});

test.afterAll(async () => {
  await ada.context.close();
  await bob.context.close();
});

const city = (page: Page) => page.getByLabel("City");
const zip = (page: Page) => page.getByLabel("Zip");
const notes = (page: Page) => page.getByLabel("Notes");
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true });

test("signs in, lists the addresses, and edits and saves one", async ({}, info) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(`/${encodeURIComponent(db)}`);
  await ada.page.getByRole("link", { name: "Oslo" }).click();
  await expect(city(ada.page)).toHaveValue("Oslo");
  await expect(save(ada.page)).toBeDisabled();
  await city(ada.page).fill("Bergen");
  // The zip follows the city.
  await expect(zip(ada.page)).toHaveValue("5003");
  await save(ada.page).click();
  await expect(ada.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await screen(ada.page, info, "saved");
  await bob.page.goto(docPath(db, made.id));
  await expect(city(bob.page)).toHaveValue("Bergen");
});

test("someone else saved first: theirs in the form, a field put back, the zip following, and a second time", async ({}, info) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  await ada.page.goto(docPath(db, made.id));
  await bob.page.goto(docPath(db, made.id));
  await city(ada.page).fill("Bergen");
  await notes(ada.page).fill("Ada's note");
  await notes(bob.page).fill("Bob's note");
  await save(bob.page).click();
  await expect(bob.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await save(ada.page).click();
  const stale = ada.page.getByRole("region", { name: "Someone else saved first" });
  await expect(stale).toBeVisible();
  // Theirs is in the form; mine is listed, the computed zip not among it.
  await expect(notes(ada.page)).toHaveValue("Bob's note");
  await expect(city(ada.page)).toHaveValue("Oslo");
  await expect(zip(ada.page)).toHaveValue("0150");
  await expect(stale.getByRole("listitem")).toHaveText([/City: yours Bergen, theirs Oslo/, /Notes: yours Ada's note, theirs Bob's note/]);
  await screen(ada.page, info, "someone-saved-first");

  await stale.getByRole("button", { name: "Use my city" }).click();
  await expect(city(ada.page)).toHaveValue("Bergen");
  await expect(zip(ada.page)).toHaveValue("5003");
  await expect(stale.getByRole("listitem")).toHaveText([/Notes:/]);
  await screen(ada.page, info, "city-restored");

  // Bob saves again before Ada does: a second 412, against the version she was looking at.
  await bob.page.reload();
  await notes(bob.page).fill("Bob again");
  await save(bob.page).click();
  await expect(bob.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await save(ada.page).click();
  await expect(notes(ada.page)).toHaveValue("Bob again");
  await expect(stale.getByRole("listitem")).toHaveText([/City: yours Bergen, theirs Oslo/]);
  await stale.getByRole("button", { name: "Use my city" }).click();
  await save(ada.page).click();
  await expect(ada.page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(stale).toBeHidden();
  await bob.page.reload();
  await expect(city(bob.page)).toHaveValue("Bergen");
  await expect(zip(bob.page)).toHaveValue("5003");
  await expect(notes(bob.page)).toHaveValue("Bob again");
});

test("deleted while being edited: saved as a new address under the same parent", async ({}, info) => {
  const parent = await makeAddress(ada.page, db, { city: "Tromsø", zip: "9008", notes: "the parent" });
  const child = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "the child" }, parent.id);
  await ada.page.goto(docPath(db, child.id));
  await notes(ada.page).fill("kept");
  await deleteAddress(bob.page, db, child.id);
  await save(ada.page).click();
  const gone = ada.page.getByRole("alert").filter({ hasText: "This address was deleted" });
  await expect(gone).toBeVisible();
  await expect(notes(ada.page)).toHaveValue("kept");
  await screen(ada.page, info, "deleted");
  await gone.getByRole("button", { name: "Save as a new address" }).click();
  await expect(ada.page).not.toHaveURL(new RegExp(`/doc/${child.id}$`));
  await expect(notes(ada.page)).toHaveValue("kept");
  await ada.page.getByRole("link", { name: "another address" }).click();
  await expect(notes(ada.page)).toHaveValue("the parent");
});

test("deleted with its parent: PARENT_GONE, then saved on its own", async ({}, info) => {
  const parent = await makeAddress(ada.page, db, { city: "Tromsø", zip: "9008", notes: "the parent" });
  const child = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "the child" }, parent.id);
  await ada.page.goto(docPath(db, child.id));
  await notes(ada.page).fill("kept");
  await deleteAddress(bob.page, db, child.id);
  await deleteAddress(bob.page, db, parent.id);
  await save(ada.page).click();
  const gone = ada.page.getByRole("alert").filter({ hasText: "This address was deleted" });
  await gone.getByRole("button", { name: "Save as a new address" }).click();
  await expect(gone.getByText("The address it belonged to is gone too.")).toBeVisible();
  await screen(ada.page, info, "parent-gone");
  await gone.getByRole("button", { name: "Save as a new address on its own" }).click();
  await expect(ada.page).not.toHaveURL(new RegExp(`/doc/${child.id}$`));
  await expect(notes(ada.page)).toHaveValue("kept");
  await expect(ada.page.getByRole("link", { name: "another address" })).toHaveCount(0);
});

test("asks before the page is left with unsaved work, and not without", async ({}) => {
  const made = await makeAddress(ada.page, db, { city: "Oslo", zip: "0150", notes: "first" });
  const page = await ada.context.newPage();
  await page.goto(docPath(db, made.id));
  await expect(city(page)).toHaveValue("Oslo");
  let asked = false;
  page.on("dialog", (dialog) => {
    if (dialog.type() === "beforeunload") asked = true;
    void dialog.accept();
  });
  await notes(page).fill("unsaved");
  // A page asks only once the person has done something on it, which fill() is.
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toBe(true);

  const clean = await ada.context.newPage();
  await clean.goto(docPath(db, made.id));
  await expect(city(clean)).toHaveValue("Oslo");
  await city(clean).fill("Oslo");
  let cleanAsked = false;
  clean.on("dialog", (dialog) => {
    if (dialog.type() === "beforeunload") cleanAsked = true;
    void dialog.accept();
  });
  await clean.close({ runBeforeUnload: true });
  await expect.poll(() => clean.isClosed()).toBe(true);
  expect(cleanAsked).toBe(false);
});
