// The Task form of the wireframes, on the built components, in real
// browsers: read mode, edit mode, read only, phone width and dark, each
// checked by axe; Save, Cancel and Delete with their questions; and the
// keyboard alone.

import { expect, test } from "@playwright/test";
import { addressBook, api, unique } from "../helpers.ts";
import { ada, checkScreen, field, personAt, PORCH, taskIn, type Task } from "./screens.ts";

test("read mode, then edit mode, then saved", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { path } = await taskIn(page, info);
  await page.goto(path);

  await expect(page.getByRole("heading", { name: "Paint the porch" })).toBeVisible();
  await expect(field(page, "Due")).toHaveText("Dec 30, 2026");
  await expect(field(page, "Status")).toHaveText("In progress");
  await expect(page.locator(".crom-form__meta")).toHaveText(/^Created by Ada Admin on /);
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete" })).toBeVisible();
  await checkScreen(page, info, "1-read", problems);

  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Paint the porch");
  await expect(page.getByLabel("Due")).toHaveValue("2026-12-30");
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByLabel("Notes").fill("Buy paint for the porch. Check the color card in the garage first. Get two cans.");
  await expect(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await checkScreen(page, info, "2-edit", problems);

  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await expect(field(page, "Notes")).toHaveText(/Get two cans\.$/);
  await page.reload();
  await expect(field(page, "Notes")).toHaveText(/Get two cans\.$/);
  await context.close();
});

test("read only: no Edit, no Delete, for a person who may not change the task", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const me = await api<{ personId: string }>(adaPage.page, "GET", "/api/v0/me");
  const { path } = await taskIn(adaPage.page, info, PORCH, [me.body.personId]);
  const bob = await personAt(browser, "bob", path);
  await expect(bob.page.getByRole("heading", { name: "Paint the porch" })).toBeVisible();
  await expect(bob.page.locator(".crom-form__meta")).toBeVisible();
  await expect(bob.page.locator(".crom-form").getByRole("button")).toHaveCount(0);
  await checkScreen(bob.page, info, "8-read-only", bob.problems);
  await bob.context.close();
  await adaPage.context.close();
});

test("phone width: the fields one under another, nothing wider than the screen", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser, { viewport: { width: 390, height: 844 } });
  const { path } = await taskIn(page, info);
  await page.goto(path);
  await expect(field(page, "Due")).toHaveText("Dec 30, 2026");
  await checkScreen(page, info, "phone-read", problems);
  await page.getByRole("button", { name: "Edit" }).click();
  const due = await page.getByLabel("Due").boundingBox();
  const status = await page.getByLabel("Status").boundingBox();
  expect(status?.y ?? 0).toBeGreaterThan((due?.y ?? 0) + (due?.height ?? 0));
  const save = await page.getByRole("button", { name: "Save" }).boundingBox();
  expect(save?.height ?? 0).toBeGreaterThanOrEqual(44);
  await checkScreen(page, info, "phone-edit", problems);
  await context.close();
});

test("dark: the system's dark mode", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser, { colorScheme: "dark" });
  const { path } = await taskIn(page, info);
  await page.goto(path);
  await expect(field(page, "Due")).toHaveText("Dec 30, 2026");
  const surface = await page.locator(".crom-form").evaluate((form) => getComputedStyle(form).backgroundColor);
  expect(surface).toBe("rgb(27, 31, 39)");
  await checkScreen(page, info, "dark-read", problems);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Title").fill("Paint the porch and the steps");
  await checkScreen(page, info, "dark-edit", problems);
  await context.close();
});

test("Cancel asks before changes are lost; Delete asks, then deletes", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  await page.goto(path);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Title").fill("Paint the fence");
  await page.getByRole("button", { name: "Cancel" }).click();
  const discard = page.getByRole("dialog", { name: "Discard your changes?" });
  await expect(discard).toBeVisible();
  await expect(discard.getByRole("button", { name: "Keep editing" })).toBeFocused();
  await checkScreen(page, info, "discard-question", problems);
  await page.keyboard.press("Escape");
  await expect(discard).toBeHidden();
  await expect(page.getByLabel("Title")).toHaveValue("Paint the fence");
  await page.getByRole("button", { name: "Cancel" }).click();
  await discard.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("heading", { name: "Paint the porch" })).toBeVisible();

  await page.getByRole("button", { name: "Delete" }).click();
  const question = page.getByRole("dialog", { name: "Delete this task?" });
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The task was deleted." })).toBeVisible();
  const gone = await api(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(gone.status).toBe(404);
  await context.close();
});

test("the keyboard alone: Edit, change, save with Enter", async ({ browser }, info) => {
  const { context, page } = await ada(browser);
  const { db, id, path } = await taskIn(page, info);
  await page.goto(path);
  const edit = page.getByRole("button", { name: "Edit" });
  await expect(edit).toBeVisible();
  for (let presses = 0; presses < 10 && !(await edit.evaluate((button) => button === document.activeElement)); presses++) await page.keyboard.press("Tab");
  await expect(edit).toBeFocused();
  await page.keyboard.press("Enter");
  const title = page.getByLabel("Title");
  await expect(title).toBeVisible();
  for (let presses = 0; presses < 10 && !(await title.evaluate((input) => input === document.activeElement)); presses++) await page.keyboard.press("Shift+Tab");
  await expect(title).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" and the steps");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Paint the porch and the steps" })).toBeVisible();
  const saved = await api<{ content: Task }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(saved.body.content.title).toBe("Paint the porch and the steps");
  await context.close();
});

test("a new task: edit mode first, then the task in read mode", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const db = await addressBook(page, unique(info, `New tasks ${Date.now()}`));
  await page.goto(`/${encodeURIComponent(db)}/new`);
  await expect(page.getByRole("heading", { name: "New task" })).toBeVisible();
  await page.getByLabel("Title").fill("Clean the gutters");
  await page.getByLabel("Status").selectOption("Open");
  await checkScreen(page, info, "new", problems);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { name: "Clean the gutters" })).toBeVisible();
  await expect(field(page, "Status")).toHaveText("Open");
  await expect(field(page, "Due")).toHaveText("Not set");
  await context.close();
});
