// The "Your first app" tutorial (docs/first-app.md): its app, built from the
// files the tutorial shows, does what the tutorial says, on another port of
// the same host as the server. Ada signs in on the server itself and makes
// the database there, as the tutorial has the reader do in the admin UI;
// the app is then given its ID.

import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { addressBook, PEOPLE, screen, unique } from "../helpers.ts";
import { SERVER } from "./vite.config.ts";

/** Signs Ada in on the server's own address, and makes a database everyone signed in may use. */
async function adaWithDatabase(page: Page, name: string): Promise<string> {
  await page.goto(`${SERVER}/auth/login`);
  await page.getByRole("link", { name: PEOPLE.ada }).click();
  await page.waitForURL((url) => url.origin === SERVER);
  return addressBook(page, name);
}

/** Gives the app in every page of the context the database ID, in place of the tutorial's placeholder. */
async function useDatabase(context: BrowserContext, databaseId: string): Promise<void> {
  await context.addInitScript((id) => {
    (window as unknown as { cromdbFirstAppDatabase: string }).cromdbFirstAppDatabase = id;
  }, databaseId);
}

/** Waits until the tab has kept a draft (written 300 ms after the last change). */
async function draftKept(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("cromdb.draft.")).length))
    .toBeGreaterThan(0);
}

test("makes, lists and edits notes, shows someone saving first, brings a draft back, and deletes", async ({ page, context }, info) => {
  await useDatabase(context, await adaWithDatabase(page, unique(info, "Notes")));
  await page.goto("/");
  await expect(page.getByText("Signed in as Ada Admin")).toBeVisible();

  // Add a note: it is listed and opened.
  await page.getByLabel("New note").fill("Groceries");
  await page.getByRole("button", { name: "Add" }).click();
  const title = page.getByLabel("Title");
  const text = page.getByLabel("Text");
  const save = page.getByRole("button", { name: "Save" });
  await expect(title).toHaveValue("Groceries");
  await expect(page.getByRole("button", { name: "Groceries" })).toBeVisible();
  await expect(page.getByLabel("New note")).toHaveValue("");
  await text.fill("milk");
  await save.click();
  await expect(save).toBeDisabled();

  // The same note in another tab, saved there first.
  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Groceries" }).click();
  await expect(other.getByLabel("Text")).toHaveValue("milk");
  await other.getByLabel("Text").fill("eggs");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(other.getByRole("button", { name: "Save" })).toBeDisabled();

  // Saving here then finds their version: it is in the form, which is clean.
  await text.fill("bread");
  await save.click();
  await expect(page.getByText("Someone else saved this note first.")).toBeVisible();
  await expect(text).toHaveValue("eggs");
  await expect(save).toBeDisabled();
  await expect(page.getByText("/text: yours bread, theirs eggs")).toBeVisible();
  await screen(page, info, "first-app-someone-saved-first");
  await page.getByRole("button", { name: "Restore mine" }).click();
  await expect(text).toHaveValue("bread");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  await expect(page.getByText("Someone else saved this note first.")).toBeHidden();

  // A refresh: clicking the note again brings the unsaved change back.
  await title.fill("Groceries for Sunday");
  await draftKept(page);
  await page.reload();
  await page.getByRole("button", { name: "Groceries" }).click();
  await expect(page.getByText("Unsaved changes restored.")).toBeVisible();
  await expect(title).toHaveValue("Groceries for Sunday");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByRole("button", { name: "Groceries for Sunday" })).toBeVisible();

  await page.getByRole("button", { name: "Delete" }).click();
  await expect(title).toBeHidden();
  await expect(page.getByRole("button", { name: "Groceries for Sunday" })).toBeHidden();
  await other.close();
});

test("says so when given a database's name instead of its ID", async ({ page, context }, info) => {
  const name = unique(info, "Named");
  await adaWithDatabase(page, name);
  await useDatabase(context, name);
  await page.goto("/");
  await expect(page.getByText(`There is no database ${name} that you can see. Databases are addressed by ID, not by name`)).toBeVisible();
});
