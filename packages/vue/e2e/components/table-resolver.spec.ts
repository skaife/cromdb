// The table and the conflict resolver in real browsers. The table's sorting
// and selection by the keyboard alone, with aria-sort and the count said;
// the resolver's choices by the keyboard alone, a conflict that changed
// meanwhile (STALE_VERSION) shown again with a note, and the resolver
// opened from the form's banner in a dialog. A replication conflict needs
// two servers; here the browser is told the task has one (page.route), as
// the form's conflict test does. Each screen checked by axe, at desktop
// and phone width.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { addressBook, api, unique } from "../helpers.ts";
import { ada, checkScreen, conflictFor, personAt, PORCH, personIdOn, refusalsExpected, taskIn } from "./screens.ts";

/** Presses Tab (or Shift+Tab) until target has the focus. */
async function tabTo(page: Page, target: Locator, back = false): Promise<void> {
  for (let presses = 0; presses < 40 && !(await target.evaluate((element) => element === document.activeElement)); presses++) await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  await expect(target).toBeFocused();
}

const TASKS = [
  { kind: "task", title: "Paint the porch", due: "2026-12-30", status: "In progress" },
  { kind: "task", title: "Clean the gutters", due: "2026-12-28", status: "Open" },
  { kind: "task", title: "Fix the gate", due: null, status: "Open" },
  { kind: "task", title: "Buy paint", due: "2027-01-04", status: "Done" },
  { kind: "task", title: "Rake the leaves", due: "2027-01-02", status: "Open" },
];

async function tasksDb(page: Page, name: string): Promise<string> {
  const db = await addressBook(page, name);
  for (const content of TASKS) expect((await api(page, "POST", `/api/v0/databases/${db}/documents`, { content })).status).toBe(201);
  return db;
}

test("the table: sorted and rows selected by the keyboard alone", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const db = await tasksDb(page, unique(info, `Tasks ${Date.now()}`));
  await page.goto(`/table/${encodeURIComponent(db)}`);
  const table = page.getByRole("table", { name: "Every task" });
  await expect(table.getByRole("row")).toHaveCount(6);
  const status = page.locator(".crom-table__selected");
  await expect(status).toHaveText("No rows selected");

  const due = table.getByRole("columnheader", { name: "Due" });
  await tabTo(page, due.getByRole("button"));
  await page.keyboard.press("Enter");
  await expect(due).toHaveAttribute("aria-sort", "ascending");
  const firstCells = table.locator("tbody th");
  await expect(firstCells).toHaveText(["Clean the gutters", "Paint the porch", "Rake the leaves", "Buy paint", "Fix the gate"]);
  await page.keyboard.press("Enter");
  await expect(due).toHaveAttribute("aria-sort", "descending");
  await expect(firstCells).toHaveText(["Buy paint", "Rake the leaves", "Paint the porch", "Clean the gutters", "Fix the gate"]);
  await page.keyboard.press("Enter");
  await expect(due).toHaveAttribute("aria-sort", "ascending");

  await tabTo(page, page.getByRole("checkbox", { name: "Select Paint the porch" }));
  await page.keyboard.press("Space");
  await expect(status).toHaveText("1 row selected");
  await tabTo(page, page.getByRole("checkbox", { name: "Select Buy paint" }));
  await page.keyboard.press("Space");
  await expect(status).toHaveText("2 rows selected");
  await expect(page.locator("[data-selected]")).toHaveText("Selected: 2");
  await checkScreen(page, info, "table", problems);

  const all = page.getByRole("checkbox", { name: "Select all 5 rows" });
  await tabTo(page, all, true);
  await page.keyboard.press("Space");
  await expect(status).toHaveText("5 rows selected");
  await page.keyboard.press("Space");
  await expect(status).toHaveText("No rows selected");
  await context.close();

  const phone = await ada(browser, { viewport: { width: 390, height: 844 } });
  await phone.page.goto(`/table/${encodeURIComponent(db)}`);
  await expect(phone.page.getByRole("table", { name: "Every task" }).getByRole("row")).toHaveCount(6);
  await checkScreen(phone.page, info, "phone-table", phone.problems);
  await phone.context.close();
});

test("the resolver: a version kept by the keyboard alone, after the conflict changed meanwhile", async ({ browser }, info) => {
  const bob = await personAt(browser, "bob", "/");
  const bobId = await personIdOn(bob.page);
  await bob.context.close();
  const { context, page, problems } = await ada(browser);
  const { db, id } = await taskIn(page, info);
  const state = await conflictFor(page, db, id, bobId);
  state.staleOnce = true;
  await page.goto(`/resolve/${encodeURIComponent(db)}/${encodeURIComponent(id)}`);

  const table = page.getByRole("table", { name: "The versions, side by side" });
  await expect(table.getByRole("columnheader")).toHaveText(["Field", "Version 1 (shown now)", "Version 2"]);
  await expect(table.getByRole("row", { name: /By Differs/ })).toContainText("Bob Baker");
  await expect(table.getByRole("row", { name: /^status Differs/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /^title/ }).locator(".crom-resolver__differs")).toHaveCount(0);
  await checkScreen(page, info, "resolver", problems);

  await tabTo(page, page.getByRole("button", { name: "Keep version 2" }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Keep version 2?" });
  await expect(dialog.getByRole("button", { name: "Keep version 2" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".crom-resolver__stale")).toHaveText(
    "The conflict changed since you opened it: another version arrived, or someone resolved it. It is shown as it is now; look again before choosing.",
  );
  await expect(table.getByRole("columnheader")).toHaveText(["Field", "Version 1 (shown now)", "Version 2", "Version 3"]);
  expect(state.sent).toEqual([]);
  refusalsExpected(problems, 412);
  await checkScreen(page, info, "resolver-stale", problems);

  await tabTo(page, page.getByRole("button", { name: "Keep version 3" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "Keep version 3?" }).getByRole("button", { name: "Keep version 3" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("The conflict is resolved.")).toBeVisible();
  await expect(page.getByText("Resolved: kept")).toBeVisible();
  expect(state.sent).toEqual([{ chooseId: `${id}-third` }]);
  await context.close();
});

test("the resolver: deleting the document, asked first, by the keyboard alone", async ({ browser }, info) => {
  const { context, page } = await ada(browser);
  const { db, id } = await taskIn(page, info);
  const state = await conflictFor(page, db, id, await personIdOn(page));
  await page.goto(`/resolve/${encodeURIComponent(db)}/${encodeURIComponent(id)}`);
  await tabTo(page, page.getByRole("button", { name: "Delete the task" }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete this task?" });
  // A warning: Cancel has the focus.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Resolved: deleted")).toBeVisible();
  expect(state.sent).toEqual([{ delete: true }]);
  await context.close();
});

test("the resolver from the form's banner, in a dialog: new content saved as the resolution", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  const state = await conflictFor(page, db, id, await personIdOn(page));
  await page.goto(`${path}?resolver`);
  const banner = page.getByRole("status").filter({ hasText: "This task is in conflict" });
  await banner.getByRole("button", { name: "Resolve the conflict" }).click();
  const dialog = page.getByRole("dialog", { name: "Resolve the conflict" });
  await expect(dialog.getByRole("table", { name: "The versions, side by side" })).toBeVisible();
  await dialog.getByRole("button", { name: "Save new content" }).click();
  await expect(dialog.getByRole("heading", { name: "New content" })).toBeFocused();
  await dialog.getByLabel("Start from").selectOption({ label: "Version 2" });
  await expect(dialog.getByLabel("Notes", { exact: true })).toHaveValue("Bob painted it.");
  await dialog.getByLabel("Notes", { exact: true }).fill("Bob painted it. Ada touched up the trim.");
  await checkScreen(page, info, "resolver-dialog", problems);
  // Enter in a field saves nothing: the dialog is outside the form.
  await dialog.getByLabel("Title", { exact: true }).press("Enter");
  await dialog.getByRole("button", { name: "Save as the resolution" }).click();
  await page.getByRole("dialog", { name: "Save this as the task?" }).getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("The conflict is resolved.")).toBeVisible();
  expect(state.sent).toHaveLength(1);
  expect(state.sent[0]).toMatchObject({ content: { status: "Done", notes: "Bob painted it. Ada touched up the trim." } });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(banner).toHaveCount(0);
  await context.close();

  const phone = await ada(browser, { viewport: { width: 390, height: 844 } });
  const again = await taskIn(phone.page, info);
  await conflictFor(phone.page, again.db, again.id, await personIdOn(phone.page));
  await phone.page.goto(`/resolve/${encodeURIComponent(again.db)}/${encodeURIComponent(again.id)}`);
  // One under the other, nothing to swipe: a list of versions, each a heading, its fields and its own Keep.
  const stack = phone.page.getByRole("list", { name: "The versions, one under the other" });
  await expect(stack.getByRole("listitem")).toHaveCount(2);
  await expect(phone.page.getByRole("table")).toHaveCount(0);
  const second = stack.getByRole("listitem").filter({ has: phone.page.getByRole("heading", { name: "Version 2" }) });
  await expect(second.getByRole("definition").filter({ hasText: "Bob painted it." })).toBeVisible();
  await expect(second.getByRole("term").filter({ hasText: /^\s*status\s*Differs/ })).toBeVisible();
  await expect(second.getByRole("button", { name: "Keep version 2" })).toBeVisible();
  await checkScreen(phone.page, info, "phone-resolver", phone.problems);
  await phone.context.close();
});

test("the resolver for someone who may only read the task: the versions, and no way out", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  const state = await conflictFor(page, db, id, await personIdOn(page));
  state.access = { read: true, update: false, delete: false };
  await page.goto(`${path}?resolver`);
  const banner = page.getByRole("status").filter({ hasText: "This task is in conflict" });
  await banner.getByRole("button", { name: "See the versions" }).click();
  const dialog = page.getByRole("dialog", { name: "This task is in conflict" });
  await expect(dialog.getByRole("heading", { name: "This task is in conflict" })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Resolve the conflict" })).toHaveCount(0);
  await expect(dialog.getByRole("table", { name: "The versions, side by side" })).toBeVisible();
  await expect(dialog.getByText("Only someone who may change this task can resolve it.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Keep|Save new content|Delete the task/ })).toHaveCount(0);
  await checkScreen(page, info, "resolver-read-only", problems);
  await context.close();
});

for (const theme of ["clean", "compact", "high-contrast"] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`the resolver from a form in the ${theme} theme, ${colorScheme}: the form's labels and values, and new content edited with its fields`, async ({ browser }, info) => {
      const { context, page, problems } = await ada(browser, { colorScheme });
      const { db, id, path } = await taskIn(page, info);
      const me = await personIdOn(page);
      const state = await conflictFor(page, db, id, me, { due: "2027-01-05", done: true, assignee: { id: me, name: "Ada" }, room: { floor: 2 } });
      await page.goto(`${path}?resolver&quick&theme=${theme}`);
      await page.getByRole("button", { name: "Resolve the conflict" }).click();
      const dialog = page.getByRole("dialog", { name: "Resolve the conflict" });
      const row = (name: string) => dialog.getByRole("row", { name: new RegExp(`^${name}`) }).getByRole("cell");
      await expect(row("Due")).toHaveText(["Dec 30, 2026", "Jan 5, 2027"]);
      await expect(row("Done")).toHaveText(["Not set", "Yes"]);
      await expect(row("Assignee")).toHaveText(["Not set", "Ada Admin"]);
      // What the form has no field for comes last, by name.
      await expect(row("room")).toHaveText(["(no field)", '{"floor":2}']);
      await expect(dialog.getByRole("rowheader").last()).toContainText("room");
      await dialog.getByRole("button", { name: "Save new content" }).click();
      await dialog.getByLabel("Start from").selectOption({ label: "Version 2" });
      await expect(dialog.getByRole("checkbox", { name: "Done" })).toBeChecked();
      await dialog.getByRole("checkbox", { name: "Done" }).uncheck();
      await dialog.getByLabel("Due", { exact: true }).fill("2027-01-06");
      await checkScreen(page, info, `10-resolver-fields-${theme}-${colorScheme}`, problems);
      await dialog.getByRole("button", { name: "Save as the resolution" }).click();
      await page.getByRole("dialog", { name: "Save this as the task?" }).getByRole("button", { name: "Save" }).click();
      await expect(dialog.getByText("The conflict is resolved.")).toBeVisible();
      expect(state.sent[0]).toMatchObject({ content: { title: "Paint the porch", due: "2027-01-06", done: false, status: "Done", assignee: { id: me, name: "Ada" }, room: { floor: 2 } } });
      await context.close();
    });
  }
}

test("the resolver from a form at phone width, by the keyboard alone, and right to left", async ({ browser }, info) => {
  const phone = await ada(browser, { viewport: { width: 390, height: 844 } });
  const { db, id, path } = await taskIn(phone.page, info);
  const state = await conflictFor(phone.page, db, id, await personIdOn(phone.page), { done: true });
  await phone.page.goto(`${path}?resolver&quick`);
  await phone.page.getByRole("button", { name: "Resolve the conflict" }).click();
  const dialog = phone.page.getByRole("dialog", { name: "Resolve the conflict" });
  const second = dialog.getByRole("listitem").filter({ has: phone.page.getByRole("heading", { name: "Version 2" }) });
  await expect(second.getByRole("term").filter({ hasText: /^\s*Done\s*Differs/ })).toBeVisible();
  // The focus is on Close, the last control: the only one while the versions load.
  await tabTo(phone.page, dialog.getByRole("button", { name: "Save new content" }), true);
  await phone.page.keyboard.press("Enter");
  await expect(dialog.getByRole("heading", { name: "New content" })).toBeFocused();
  await tabTo(phone.page, dialog.getByRole("checkbox", { name: "Done" }));
  await phone.page.keyboard.press("Space");
  await expect(dialog.getByRole("checkbox", { name: "Done" })).toBeChecked();
  await checkScreen(phone.page, info, "10-phone-resolver-fields", phone.problems);
  await tabTo(phone.page, dialog.getByRole("button", { name: "Save as the resolution" }));
  await phone.page.keyboard.press("Enter");
  await expect(phone.page.getByRole("dialog", { name: "Save this as the task?" }).getByRole("button", { name: "Save" })).toBeFocused();
  await phone.page.keyboard.press("Enter");
  await expect(dialog.getByText("The conflict is resolved.")).toBeVisible();
  // Tabbing through the other fields changed nothing in them.
  const { progress, ...content } = (state.sent[0] as { content: Record<string, unknown> }).content;
  expect(content).toEqual({ ...PORCH, notes: "Buy paint for the porch. Check the color card in the garage first.", done: true });
  expect(progress).toBe(0.5);
  await phone.context.close();

  const rtl = await ada(browser);
  const again = await taskIn(rtl.page, info);
  await conflictFor(rtl.page, again.db, again.id, await personIdOn(rtl.page), { done: true });
  await rtl.page.goto(`${again.path}?resolver&quick&rtl`);
  await rtl.page.getByRole("button", { name: "Resolve the conflict" }).click();
  await rtl.page.getByRole("dialog").getByRole("button", { name: "Save new content" }).click();
  await checkScreen(rtl.page, info, "10-rtl-resolver-fields", rtl.problems);
  await rtl.context.close();
});
