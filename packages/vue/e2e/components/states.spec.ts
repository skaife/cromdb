// The form's states in real browsers, with two people in two browser
// contexts where a state needs another person: someone saved first, the task
// deleted (and its parent too), the session ended, unsaved changes restored,
// a change that saves at once refused, and a task in conflict. Each checked
// by axe; restore and "Done reviewing" with the keyboard alone; dark for
// the first two.

import { expect, test, type Page } from "@playwright/test";
import { api } from "../helpers.ts";
import { ada, checkScreen, conflictFor, field, personAt, personIdOn, PORCH, refusalsExpected, taskIn, type Task } from "./screens.ts";

const MY_NOTES = "Buy paint for the porch. Check the color card in the garage first. Get two cans.";

/** Saves the task through the API as the person signed in on page, over its current version. */
async function saveAs(page: Page, db: string, id: string, change: Partial<Task>): Promise<void> {
  const path = `/api/v0/databases/${db}/documents/${id}`;
  const current = await api<{ content: Task; version: string }>(page, "GET", path);
  expect(current.status).toBe(200);
  const saved = await api(page, "PUT", path, { content: { ...current.body.content, ...change } }, current.body.version);
  expect(saved.status).toBe(200);
}

/** Deletes a document through the API as the person signed in on page. */
async function deleteAs(page: Page, db: string, id: string): Promise<void> {
  const path = `/api/v0/databases/${db}/documents/${id}`;
  const current = await api<{ version: string }>(page, "GET", path);
  expect(current.status).toBe(200);
  expect((await api(page, "DELETE", path, undefined, current.body.version)).status).toBe(200);
}

/** Ada edits the notes of the task at path, in edit mode. */
async function editNotes(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Notes").fill(MY_NOTES);
}

const banner = (page: Page) => page.locator(".crom-banner");

test("someone saved first: Bob's version in the form, Ada's values to restore, by keyboard", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { db, id, path } = await taskIn(adaPage.page, info);
  await editNotes(adaPage.page, path);

  // Bob saves first, through the form in his own browser.
  const bob = await personAt(browser, "bob", path);
  await bob.page.getByRole("button", { name: "Edit" }).click();
  await bob.page.getByLabel("Due").fill("2027-01-05");
  await bob.page.getByLabel("Notes").fill("Buy paint for the porch. Bob has the color card.");
  await bob.page.getByRole("button", { name: "Save" }).click();
  await expect(bob.page.getByRole("button", { name: "Edit" })).toBeVisible();

  const page = adaPage.page;
  await page.getByRole("button", { name: "Save" }).click();
  const shown = banner(page);
  await expect(shown.getByRole("heading", { name: "Bob Baker saved this task first" })).toBeFocused();
  await expect(shown).toHaveText(/Bob Baker's version is in the form now\./);
  await expect(page.getByLabel("Notes")).toHaveValue("Buy paint for the porch. Bob has the color card.");
  await expect(page.getByText(`Your value: ${MY_NOTES}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  refusalsExpected(adaPage.problems, 412);
  await checkScreen(page, info, "3-stale", adaPage.problems);

  // The keyboard alone: on to Restore, then back to Done reviewing.
  const restore = page.locator("[data-crom-field='/notes']").getByRole("button", { name: "Restore" });
  for (let presses = 0; presses < 15 && !(await restore.evaluate((button) => button === document.activeElement)); presses++) await page.keyboard.press("Tab");
  await expect(restore).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  const done = shown.getByRole("button", { name: "Done reviewing" });
  for (let presses = 0; presses < 15 && !(await done.evaluate((button) => button === document.activeElement)); presses++) await page.keyboard.press("Shift+Tab");
  await expect(done).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(banner(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  const saved = await api<{ content: Task }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(saved.body.content).toMatchObject({ due: "2027-01-05", notes: MY_NOTES });
  await bob.context.close();
  await adaPage.context.close();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`already made (${colorScheme}): Bob saved the same notes first; Ada's save writes nothing, and the banner says who`, async ({ browser }, info) => {
    const adaPage = await ada(browser, { colorScheme });
    const { db, id, path } = await taskIn(adaPage.page, info);
    await editNotes(adaPage.page, path);

    // Bob makes the same change, and another of his own, through the form in his own browser.
    const bob = await personAt(browser, "bob", path, { colorScheme });
    await bob.page.getByRole("button", { name: "Edit" }).click();
    await bob.page.getByLabel("Due").fill("2027-01-05");
    await bob.page.getByLabel("Notes").fill(MY_NOTES);
    await bob.page.getByRole("button", { name: "Save" }).click();
    await expect(bob.page.getByRole("button", { name: "Edit" })).toBeVisible();
    const documentPath = `/api/v0/databases/${db}/documents/${id}`;
    const bobs = await api<{ version: string }>(bob.page, "GET", documentPath);

    const page = adaPage.page;
    await page.getByRole("button", { name: "Save" }).click();
    const shown = banner(page);
    await expect(shown.getByRole("heading", { name: "Bob Baker already made this change" })).toBeFocused();
    await expect(shown).toHaveAttribute("role", "status");
    await expect(shown).toHaveClass(/crom-banner--already-made/);
    await expect(shown).toHaveText(/Nothing needed saving\. The task is shown as it is now\./);
    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(field(page, "Notes")).toHaveText(MY_NOTES);
    await expect(field(page, "Due")).toHaveText("Jan 5, 2027");
    // Nothing was written: the version is Bob's.
    const stored = await api<{ version: string }>(page, "GET", documentPath);
    expect(stored.body.version).toBe(bobs.body.version);
    refusalsExpected(adaPage.problems, 412);
    await checkScreen(page, info, colorScheme === "light" ? "9-already-made" : "9-already-made-dark", adaPage.problems);

    // Going back to editing ends it.
    await page.getByRole("button", { name: "Edit" }).click();
    await expect(banner(page)).toHaveCount(0);
    await bob.context.close();
    await adaPage.context.close();
  });
}

test("gone: Bob deleted the task while Ada edited; her version is kept and saved as a new task", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { path } = await taskIn(adaPage.page, info);
  await editNotes(adaPage.page, path);

  const bob = await personAt(browser, "bob", path);
  await bob.page.getByRole("button", { name: "Delete" }).click();
  await bob.page.getByRole("dialog", { name: "Delete this task?" }).getByRole("button", { name: "Delete" }).click();
  await expect(bob.page.getByText("The task was deleted.")).toBeVisible();

  const page = adaPage.page;
  await page.getByRole("button", { name: "Save" }).click();
  const shown = page.getByRole("alert").filter({ hasText: "This task was deleted" });
  await expect(shown.getByRole("heading", { name: "This task was deleted" })).toBeFocused();
  await expect(shown).toHaveText(/Your version is below, so nothing you typed is lost\./);
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  await expect(page.getByRole("button", { name: "Discard" })).toBeVisible();
  const saveNew = page.getByRole("button", { name: "Save as a new task" });
  await expect(saveNew).toBeEnabled();
  refusalsExpected(adaPage.problems, 404);
  await checkScreen(page, info, "4-gone", adaPage.problems);

  await saveNew.click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(field(page, "Notes")).toHaveText(MY_NOTES);
  await expect(banner(page)).toHaveCount(0);
  await bob.context.close();
  await adaPage.context.close();
});

test("gone with its parent: saved as a new task on its own", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { db, id: listId } = await taskIn(adaPage.page, info, { ...PORCH, title: "Chores" });
  const child = await api<{ id: string }>(adaPage.page, "POST", `/api/v0/databases/${db}/documents`, { content: PORCH, parentId: listId });
  expect(child.status).toBe(201);
  const path = `/${encodeURIComponent(db)}/${encodeURIComponent(child.body.id)}`;
  await editNotes(adaPage.page, path);

  const bob = await personAt(browser, "bob", "/");
  await deleteAs(bob.page, db, child.body.id);
  await deleteAs(bob.page, db, listId);

  const page = adaPage.page;
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Save as a new task" }).click();
  const shown = page.getByRole("alert").filter({ hasText: "This task was deleted" });
  await expect(shown).toHaveText(/The document it belonged to was deleted too, or you can no longer read it\./);
  const onItsOwn = page.getByRole("button", { name: "Save as a new task on its own" });
  await expect(onItsOwn).toBeVisible();
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  refusalsExpected(adaPage.problems, 400, 404);
  await checkScreen(page, info, "4b-gone-parent", adaPage.problems);

  await onItsOwn.click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(field(page, "Notes")).toHaveText(MY_NOTES);
  // The new task is top-level: its own parent.
  const found = await api<{ documents: { id: string; parentId: string; content: Task }[] }>(page, "POST", `/api/v0/databases/${db}/find`, {});
  const made = found.body.documents.filter((document) => document.content.notes === MY_NOTES);
  expect(made).toHaveLength(1);
  expect(made[0]?.parentId).toBe(made[0]?.id);
  await bob.context.close();
  await adaPage.context.close();
});

test("session ended mid-edit: said in the form and the session bar; the work comes back after signing in", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { path } = await taskIn(page, info);
  await editNotes(page, path);
  await context.clearCookies();
  await page.getByRole("button", { name: "Save" }).click();

  const shown = page.getByRole("alert").filter({ hasText: "Your session ended" });
  await expect(shown).toHaveText(/Your unsaved changes are kept in this tab and come back after you sign in\./);
  await expect(page.locator(".crom-session-bar")).toContainText("Session ended");
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  refusalsExpected(problems, 401);
  await checkScreen(page, info, "5-session", problems);

  await shown.getByRole("button", { name: "Sign in again" }).click();
  await page.getByRole("link", { name: "Ada Admin (ada@example.com)" }).click();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await expect(page.getByRole("status").filter({ hasText: "Unsaved changes restored" })).toBeVisible();
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  await context.close();
});

test("unsaved changes restored after a reload; Discard changes asks, then throws them away", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { path } = await taskIn(page, info);
  await editNotes(page, path);
  await expect.poll(() => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("cromdb.draft.")).length)).toBe(1);
  // The page asks before a reload with unsaved work; the person says leave.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();

  const shown = page.getByRole("status").filter({ hasText: "Unsaved changes restored" });
  await expect(shown).toHaveText(/You were editing this task before the page reloaded\. Your changes are back in the form\./);
  await expect(page.getByLabel("Notes")).toHaveValue(MY_NOTES);
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await checkScreen(page, info, "6-restored", problems);

  await shown.getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("dialog", { name: "Discard your changes?" }).getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(field(page, "Notes")).toHaveText(PORCH.notes);
  await expect(banner(page)).toHaveCount(0);
  await context.close();
});

test("save-on-change: saved at once; refused after Bob saved first, with the current value and a note", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { db, id, path } = await taskIn(adaPage.page, info);
  const page = adaPage.page;
  await page.goto(`${path}?quick`);
  const status = page.getByLabel("Status");
  await expect(status).toBeVisible();
  await expect(field(page, "Title")).toHaveText("Paint the porch");
  await status.selectOption("Done");
  await expect.poll(async () => (await api<{ content: Task }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`)).body.content.status).toBe("Done");

  const bob = await personAt(browser, "bob", "/");
  await saveAs(bob.page, db, id, { status: "Open", due: "2027-01-05" });

  await status.selectOption("In progress");
  const note = page.locator("[data-crom-field='/status'] [role=status]");
  await expect(note).toHaveText("This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.");
  await expect(status).toHaveValue("0");
  await expect(field(page, "Due")).toHaveText("Jan 5, 2027");
  const stored = await api<{ content: Task }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(stored.body.content.status).toBe("Open");
  refusalsExpected(adaPage.problems, 412);
  await checkScreen(page, info, "7-save-on-change", adaPage.problems);
  await bob.context.close();
  await adaPage.context.close();
});

test("in conflict: the banner names who made the version that isn't shown, right for each of the two, and links to where it is resolved", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  const bob = await personAt(browser, "bob", "/");
  const bobId = await personIdOn(bob.page);
  await conflictFor(page, db, id, bobId);
  await conflictFor(bob.page, db, id, bobId);
  await page.goto(path);
  const shown = page.getByRole("status").filter({ hasText: "This task is in conflict" });
  await expect(shown).toHaveText(/Bob Baker changed this task on another server at the same time\./);
  await expect(shown.getByRole("link", { name: "Resolve the conflict" })).toHaveAttribute("href", `/conflicts/${id}`);
  await checkScreen(page, info, "conflict", problems);
  await context.close();

  // Ada's version is the one shown: for Bob, the sentence is about their own.
  await bob.page.goto(path);
  await expect(bob.page.getByRole("status").filter({ hasText: "This task is in conflict" })).toHaveText(/You also changed this task on another server at the same time\. That version isn't the one shown here\./);
  await checkScreen(bob.page, info, "10-conflict-you", bob.problems);
  await bob.context.close();
});

test("dark: someone saved first, and gone", async ({ browser }, info) => {
  const adaPage = await ada(browser, { colorScheme: "dark" });
  const page = adaPage.page;
  const bob = await personAt(browser, "bob", "/");

  const first = await taskIn(page, info);
  await editNotes(page, first.path);
  await saveAs(bob.page, first.db, first.id, { notes: "Buy paint for the porch. Bob has the color card." });
  await page.getByRole("button", { name: "Save" }).click();
  await expect(banner(page).getByRole("heading", { name: "Bob Baker saved this task first" })).toBeFocused();
  refusalsExpected(adaPage.problems, 412);
  await checkScreen(page, info, "dark-3-stale", adaPage.problems);

  const second = await taskIn(page, info);
  await editNotes(page, second.path);
  await deleteAs(bob.page, second.db, second.id);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(banner(page).getByRole("heading", { name: "This task was deleted" })).toBeFocused();
  refusalsExpected(adaPage.problems, 404);
  await checkScreen(page, info, "dark-4-gone", adaPage.problems);
  await bob.context.close();
  await adaPage.context.close();
});
