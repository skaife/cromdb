// Lists in real browsers: the shopping list grouped To get and Got, each
// row's Got checkbox saving as soon as it is ticked, with two people (a
// tick that came too late shows in its row); a list a page at a time; a
// task's items (a children list) and the message for a new task; the
// shopping list at phone width and right to left. Each checked by axe.

import { expect, test, type Page } from "@playwright/test";
import { addressBook, api, unique } from "../helpers.ts";
import { ada, checkScreen, personAt, refusalsExpected, taskIn } from "./screens.ts";

/** Makes documents through the API as the person signed in on page. */
async function make(page: Page, db: string, contents: Record<string, unknown>[], parentId?: string): Promise<string[]> {
  const ids = [];
  for (const content of contents) {
    const made = await api<{ id: string }>(page, "POST", `/api/v0/databases/${db}/documents`, { content, ...(parentId === undefined ? {} : { parentId }) });
    expect(made.status).toBe(201);
    ids.push(made.body.id);
  }
  return ids;
}

const ITEMS = [
  { kind: "item", text: "Milk", got: false },
  { kind: "item", text: "Bread", got: true },
  { kind: "item", text: "Apples", got: false },
  { kind: "item", text: "Eggs", got: false },
  { kind: "item", text: "Coffee", got: false },
];

const group = (page: Page, heading: RegExp) => page.locator(".crom-list__group").filter({ has: page.getByRole("heading", { name: heading }) });

test("the shopping list, grouped: a tick moves an item, and a tick that came too late says so in its row", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const db = await addressBook(adaPage.page, unique(info, `Shopping ${Date.now()}`));
  await make(adaPage.page, db, ITEMS);
  const path = `/shop/${encodeURIComponent(db)}`;
  const bob = await personAt(browser, "bob", path);
  const page = adaPage.page;
  await page.goto(path);

  await expect(page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Got (1)" })).toBeVisible();
  expect(await group(page, /^To get/).locator(".crom-field__label").allTextContents()).toEqual(["Apples", "Coffee", "Eggs", "Milk"]);
  await checkScreen(page, info, "list-grouped", adaPage.problems);

  // Ada ticks Milk by the keyboard: it moves to Got at once, with no read of
  // the list, and the focus goes with it.
  await page.getByRole("checkbox", { name: "Milk" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("heading", { name: "Got (2)" })).toBeVisible();
  await expect(group(page, /^Got/).getByRole("checkbox", { name: "Milk" })).toBeChecked();
  await expect(group(page, /^Got/).getByRole("checkbox", { name: "Milk" })).toBeFocused();

  // Bob's list was read before: his tick of Milk is refused, and the row says
  // so. The row loaded Ada's version, so Milk moves to Got for him at once,
  // with the counts, and the note goes with it.
  const bobMilk = bob.page.getByRole("checkbox", { name: "Milk" });
  await expect(bobMilk).not.toBeChecked();
  await bobMilk.focus();
  await bob.page.keyboard.press("Space");
  await expect(bob.page.getByRole("heading", { name: "To get (3)" })).toBeVisible();
  await expect(bob.page.getByRole("heading", { name: "Got (2)" })).toBeVisible();
  const bobGotMilk = group(bob.page, /^Got/).getByRole("checkbox", { name: "Milk" });
  await expect(bobGotMilk).toBeChecked();
  await expect(bobGotMilk).toBeFocused();
  const row = group(bob.page, /^Got/).locator(".crom-list__row").filter({ has: bob.page.getByRole("checkbox", { name: "Milk" }) });
  await expect(row.locator(".crom-field__note")).toHaveText("This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.");
  expect(await group(bob.page, /^To get/).locator(".crom-field__label").allTextContents()).toEqual(["Apples", "Coffee", "Eggs"]);
  refusalsExpected(bob.problems, 412);
  await checkScreen(bob.page, info, "list-refused", bob.problems);

  // Bob reads the list again: nothing moves.
  await bob.page.getByRole("button", { name: "Refresh" }).click();
  await expect(bob.page.getByRole("heading", { name: "Got (2)" })).toBeVisible();
  await expect(bob.page.getByRole("heading", { name: "To get (3)" })).toBeVisible();

  // An item added in the add slot, by Enter.
  await page.getByLabel("Item", { exact: true }).fill("Butter");
  await page.getByLabel("Item", { exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Butter" })).toBeVisible();
  await expect(page.getByLabel("Item", { exact: true })).toHaveValue("");
  await bob.context.close();
  await adaPage.context.close();
});

test("a list a page at a time, with Previous and Next", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const db = await addressBook(page, unique(info, `Paged ${Date.now()}`));
  await make(
    page,
    db,
    ["Paint the porch", "Clean the gutters", "Fix the gate", "Buy paint", "Rake the leaves", "Wash the car", "Mow the lawn"].map((title) => ({ kind: "task", title })),
  );
  await page.goto(`/paged/${encodeURIComponent(db)}`);
  const list = page.getByRole("list", { name: "Tasks" });
  await expect(list.getByRole("listitem")).toHaveText(["Paint the porch", "Clean the gutters", "Fix the gate"]);
  const pages = page.getByRole("navigation", { name: "Pages" });
  await expect(pages.getByRole("button", { name: "Previous" })).toBeDisabled();
  await pages.getByRole("button", { name: "Next" }).click();
  await expect(list.getByRole("listitem")).toHaveText(["Buy paint", "Rake the leaves", "Wash the car"]);
  await expect(pages).toContainText("Page 2");
  await checkScreen(page, info, "list-paged", problems);
  await pages.getByRole("button", { name: "Next" }).click();
  await expect(list.getByRole("listitem")).toHaveText(["Mow the lawn"]);
  await expect(pages.getByRole("button", { name: "Next" })).toBeDisabled();
  await context.close();
});

test("a task's items: added under the task, ticked off, and for a new task the message to save it first", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  await make(page, db, [{ text: "Buy paint", done: true }, { text: "Sand the boards", done: false }], id);
  await page.goto(`${path}?items`);
  const items = page.getByRole("list", { name: "Items" });
  await expect(items.getByRole("checkbox")).toHaveCount(2);
  await expect(page.getByRole("checkbox", { name: "Buy paint" })).toBeChecked();

  // The add slot's form is inside the task's: Enter saves the item alone.
  await page.getByLabel("New item").fill("Tape the windows");
  await page.getByLabel("New item").press("Enter");
  await expect(items.getByRole("checkbox", { name: "Tape the windows" })).toBeVisible();
  await expect(page.getByLabel("New item")).toHaveValue("");
  const made = await api<{ documents: { content: { text: string } }[] }>(page, "POST", `/api/v0/databases/${db}/find`, { filter: { parentId: id } });
  expect(made.body.documents.map((document) => document.content.text).sort()).toEqual(["Buy paint", "Sand the boards", "Tape the windows"]);
  expect(await page.locator("form").count()).toBe(1);

  await page.getByRole("checkbox", { name: "Sand the boards" }).check();
  await expect(page.getByRole("checkbox", { name: "Sand the boards" })).toBeChecked();
  await checkScreen(page, info, "children", problems);

  await page.goto(`/${encodeURIComponent(db)}/new?items`);
  await expect(page.getByText("Save the task first to add items here.")).toBeVisible();
  await expect(page.getByLabel("New item")).toHaveCount(0);
  await checkScreen(page, info, "children-new", problems);
  await page.getByLabel("Title").fill("Clean the gutters");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByLabel("New item")).toBeVisible();
  await expect(page.getByText("There's nothing here yet.")).toBeVisible();
  await context.close();
});

test("the shopping list at phone width, and right to left", async ({ browser }, info) => {
  const setup = await ada(browser);
  const db = await addressBook(setup.page, unique(info, `Shopping ${Date.now()}`));
  await make(setup.page, db, ITEMS);
  await setup.context.close();

  const phone = await ada(browser, { viewport: { width: 390, height: 844 } });
  await phone.page.goto(`/shop/${encodeURIComponent(db)}`);
  await expect(phone.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  await checkScreen(phone.page, info, "phone-list", phone.problems);
  await phone.context.close();

  const rtl = await ada(browser);
  await rtl.page.goto(`/shop/${encodeURIComponent(db)}?rtl`);
  await expect(rtl.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  const [box, label] = await Promise.all([rtl.page.getByRole("checkbox", { name: "Apples" }).boundingBox(), rtl.page.locator(".crom-field__label", { hasText: "Apples" }).boundingBox()]);
  // Right to left: the box is to the right of its label.
  expect((box?.x ?? 0) > (label?.x ?? 0)).toBe(true);
  await checkScreen(rtl.page, info, "rtl-list", rtl.problems);
  await rtl.context.close();
});
