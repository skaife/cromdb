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
import { ada, checkScreen, personAt, personIdOn, refusalsExpected, taskIn } from "./screens.ts";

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

type Json = Record<string, unknown>;

/**
 * Tells page the task id is in conflict: the document says inConflict, and
 * the conflict has two versions (Ada's, shown now, and Bob's), until it is
 * resolved. resolve: what the next resolve answers (412 makes a third
 * version arrive first). The bodies sent are kept in sent.
 */
async function conflictFor(page: Page, db: string, id: string, bobId: string) {
  const path = `/api/v0/databases/${db}/documents/${id}`;
  const real = (await api<Json>(page, "GET", path)).body;
  const content = real["content"] as Json;
  const version = (versionId: string, more: Json, by: string, at: string) => ({
    document: { ...real, id: versionId, content: { ...content, ...more }, updatedBy: by, updatedAt: at },
    isPrimary: versionId === id,
    authorized: true,
    deleted: false,
  });
  const state = {
    resolved: false,
    staleOnce: false,
    /** What the document says the person may do; null: as the server says. */
    access: null as Json | null,
    sent: [] as Json[],
    conflict: {
      primaryId: id,
      version: "c1",
      versions: [
        version(id, { notes: "Buy paint for the porch. Check the color card in the garage first." }, String(real["updatedBy"]), "2026-12-20T09:00:00.000Z"),
        version(`${id}-bob`, { status: "Done", notes: "Bob painted it." }, bobId, "2026-12-20T09:05:00.000Z"),
      ],
    },
  };
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as Json;
    await route.fulfill({ response, json: { ...body, inConflict: !state.resolved, ...(state.access === null ? {} : { access: state.access }) } });
  });
  await page.route(`**${path}/conflict`, async (route) => {
    if (state.resolved) return route.fulfill({ status: 404, json: { error: { code: "NOT_FOUND", message: "This document isn't in conflict." } } });
    await route.fulfill({ status: 200, json: state.conflict, headers: { etag: `"${state.conflict.version}"` } });
  });
  await page.route(`**${path}/conflict/resolve`, async (route) => {
    const body = route.request().postDataJSON() as Json;
    if (state.staleOnce) {
      state.staleOnce = false;
      state.conflict = {
        ...state.conflict,
        version: "c2",
        versions: [...state.conflict.versions, version(`${id}-third`, { status: "Open", notes: "A third version, from another server." }, bobId, "2026-12-20T09:07:00.000Z")],
      };
      return route.fulfill({ status: 412, json: { error: { code: "STALE_VERSION", message: "The conflict changed." } } });
    }
    expect(route.request().headers()["if-match"]).toBe(`"${state.conflict.version}"`);
    state.sent.push(body);
    state.resolved = true;
    await route.fulfill({ status: 200, json: { editedThroughConflict: false } });
  });
  return state;
}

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
  await expect(dialog.getByLabel("notes", { exact: true })).toHaveValue("Bob painted it.");
  await dialog.getByLabel("notes", { exact: true }).fill("Bob painted it. Ada touched up the trim.");
  await checkScreen(page, info, "resolver-dialog", problems);
  // Enter in a field saves nothing: the dialog is outside the form.
  await dialog.getByLabel("title", { exact: true }).press("Enter");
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
