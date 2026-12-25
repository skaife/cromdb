// The fields of S3 in real browsers: a form with every field type, read
// and edit, at desktop and phone width, dark and right to left; the
// keyboard alone for the combobox, the multi-select, the tag input, the
// radio group and the person field; a checkbox that saves at once; the
// assignee who may then change the task; and two documents in one form,
// with two people. Each screen is checked by axe.

import { expect, test, type Page } from "@playwright/test";
import { api } from "../helpers.ts";
import { ada, checkScreen, familyIn, field, personAt, personIdOn, PORCH, refusalsExpected, taskIn } from "./screens.ts";

const FAMILY = [
  { id: "family-carol", name: "Carol Reyes" },
  { id: "family-dan", name: "Dan Okafor" },
];

/** A job with a value in every field. */
const JOB = {
  title: "Paint the fence",
  status: "In progress",
  progress: 0.5,
  coats: 2,
  budget: 180,
  finish: "Satin",
  store: "Hardware store",
  days: ["Sat", "Sun"],
  items: ["Brushes", "Paint", "Primer"],
  tags: ["outdoor", "weekend"],
  due: "2027-01-09",
  at: "09:30",
  starts: "2027-01-09T08:30:00.000Z",
  assignee: { id: "family-carol", name: "Carol Reyes" },
  helpers: [{ id: "family-dan", name: "Dan Okafor" }],
  paid: false,
  notes: "Two coats on the street side.",
};

/** The job, in a tasks database with the family, as Ada; its address for the fields page. */
async function jobIn(page: Page, info: Parameters<typeof taskIn>[1], job: Record<string, unknown> = JOB): Promise<{ db: string; id: string; path: string }> {
  const { db } = await taskIn(page, info);
  await familyIn(page, db, FAMILY);
  const fieldTypes = "starts" in job ? { fieldTypes: { "/starts": "datetime" } } : {};
  const made = await api<{ id: string }>(page, "POST", `/api/v0/databases/${db}/documents`, { content: job, ...fieldTypes });
  expect(made.status).toBe(201);
  return { db, id: made.body.id, path: `/${encodeURIComponent(db)}/${encodeURIComponent(made.body.id)}?fields` };
}

async function content(page: Page, db: string, id: string): Promise<Record<string, unknown>> {
  const got = await api<{ content: Record<string, unknown> }>(page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(got.status).toBe(200);
  return got.body.content;
}

test("every field type, read and edit", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { path } = await jobIn(page, info);
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "Paint the fence" })).toBeVisible();
  await expect(field(page, "Progress")).toHaveText("50%");
  await expect(field(page, "Coats")).toHaveText("2");
  await expect(field(page, "Budget")).toHaveText("€180.00");
  await expect(field(page, "Finish")).toHaveText("Satin");
  await expect(field(page, "Days")).toHaveText("Sat, Sun");
  await expect(field(page, "Items")).toHaveText("Brushes, Paint, Primer");
  await expect(field(page, "Tags")).toHaveText("outdoor, weekend");
  await expect(field(page, "At")).toHaveText("9:30 AM");
  await expect(field(page, "Starts")).toHaveText("Jan 9, 2027, 9:30 AM (GMT+1)");
  await expect(field(page, "Assignee")).toHaveText("Carol Reyes");
  await expect(field(page, "Helpers")).toHaveText("Dan Okafor");
  await expect(field(page, "Paid")).toHaveText("No");
  await checkScreen(page, info, "fields-read", problems);

  await page.getByRole("button", { name: "Edit" }).click();
  await expect(page.getByLabel("Budget")).toHaveValue("180");
  await expect(page.getByRole("radio", { name: "Satin" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Sat" })).toBeChecked();
  await expect(page.getByRole("listbox", { name: "Items" }).getByRole("option", { name: "Paint" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByLabel("Starts")).toHaveValue("2027-01-09T09:30");
  await expect(page.getByRole("combobox", { name: "Assignee" })).toHaveValue("Carol Reyes");
  await checkScreen(page, info, "fields-edit", problems);
  await context.close();
});

test("the combobox, multi-select, tags, radio buttons and person field with the keyboard alone", async ({ browser }, info) => {
  const { context, page, problems } = await ada(browser);
  const { db, id, path } = await jobIn(page, info, { title: "Paint the fence", days: [], items: [], tags: [], helpers: [], assignee: null, finish: null, store: null });
  await page.goto(path);
  await page.getByRole("button", { name: "Edit" }).click();

  // Radio buttons: Tab in, the arrows choose.
  await page.getByRole("radio", { name: "Matte" }).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Gloss" })).toBeChecked();

  // The combobox: typing filters, Down moves, Enter chooses, Esc closes, Home and End stay in the text.
  await page.keyboard.press("Tab");
  const store = page.getByRole("combobox", { name: "Store" });
  await expect(store).toBeFocused();
  await page.keyboard.type("re");
  await expect(store).toHaveAttribute("aria-expanded", "true");
  const stores = page.getByRole("listbox", { name: "Store" }).getByRole("option");
  await expect(stores).toHaveText(["Garden centre", "Hardware store"]);
  await checkScreen(page, info, "combobox-open", problems);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(store).toHaveAttribute("aria-activedescendant", (await stores.nth(1).getAttribute("id")) ?? "");
  await page.keyboard.press("Enter");
  await expect(store).toHaveValue("Hardware store");
  await expect(store).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowDown");
  await expect(store).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(store).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Home");
  await page.keyboard.type("The ");
  await page.keyboard.press("End");
  await page.keyboard.type(" on Main Street");
  await expect(store).toHaveValue("The Hardware store on Main Street");

  // Days: checkboxes, Space ticks.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Mon" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Wed" })).toBeChecked();

  // The multi-select: Down and Up move, Home and End, Space and Enter choose.
  const list = page.getByRole("listbox", { name: "Items" });
  await list.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("Space");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(list.getByRole("option", { selected: true })).toHaveText(["Drop cloth", "Sandpaper"]);

  // Tags: Enter adds, Backspace in the empty box removes the last, Left goes to the tags, Delete removes one, Esc goes back.
  await page.keyboard.press("Tab");
  // With suggestions (a datalist) the box is a combobox to the browser.
  const tags = page.getByRole("combobox", { name: "Tags" });
  await expect(tags).toBeFocused();
  for (const tag of ["fence", "outdoor", "garden", "weekend"]) {
    await page.keyboard.type(tag);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Backspace");
  await expect(page.locator(".crom-tag__text")).toHaveText(["fence", "outdoor", "garden"]);
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("button", { name: "Remove garden" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Delete");
  await expect(page.locator(".crom-tag__text")).toHaveText(["fence", "garden"]);
  await expect(page.getByRole("button", { name: "Remove garden" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(tags).toBeFocused();
  await page.keyboard.type("weekend");
  await page.keyboard.press("Enter");
  await checkScreen(page, info, "tags", problems);

  // The person field: the family and the person signed in, by keyboard.
  const assignee = page.getByRole("combobox", { name: "Assignee" });
  await assignee.focus();
  await page.keyboard.press("ArrowDown");
  const people = page.getByRole("listbox", { name: "Assignee" }).getByRole("option");
  await expect(people).toHaveText(["Carol Reyes", "Dan Okafor", "Ada Admin (signed in)"]);
  await checkScreen(page, info, "person-open", problems);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(assignee).toHaveValue("Ada Admin");
  const helpers = page.getByRole("combobox", { name: "Helpers" });
  await helpers.focus();
  await page.keyboard.type("dan");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("car");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Backspace");
  await expect(page.locator("[data-crom-field='/helpers'] .crom-tag__text")).toHaveText(["Dan Okafor"]);

  // Enter in a text field saves.
  await page.getByLabel("Title").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  const me = await personIdOn(page);
  expect(await content(page, db, id)).toMatchObject({
    finish: "Gloss",
    store: "The Hardware store on Main Street",
    days: ["Mon", "Wed"],
    items: ["Drop cloth", "Sandpaper"],
    tags: ["fence", "garden", "weekend"],
    assignee: { id: me, name: "Ada Admin" },
    helpers: [{ id: "family-dan", name: "Dan Okafor" }],
  });
  await context.close();
});

test("phone width, dark, and right to left", async ({ browser }, info) => {
  const phone = await ada(browser, { viewport: { width: 390, height: 844 } });
  const { path } = await jobIn(phone.page, info);
  await phone.page.goto(path);
  await expect(field(phone.page, "Budget")).toHaveText("€180.00");
  await checkScreen(phone.page, info, "fields-phone-read", phone.problems);
  await phone.page.getByRole("button", { name: "Edit" }).click();
  await expect(phone.page.getByRole("combobox", { name: "Assignee" })).toHaveValue("Carol Reyes");
  await checkScreen(phone.page, info, "fields-phone-edit", phone.problems);
  await phone.context.close();

  const dark = await personAt(browser, "ada", "/", { colorScheme: "dark" });
  await dark.page.goto(path);
  await dark.page.getByRole("button", { name: "Edit" }).click();
  await expect(dark.page.getByLabel("Budget")).toHaveValue("180");
  await checkScreen(dark.page, info, "fields-dark-edit", dark.problems);
  await dark.context.close();

  const rtl = await personAt(browser, "ada", "/");
  await rtl.page.goto(`${path}&rtl`);
  await expect(rtl.page.locator("html")).toHaveAttribute("dir", "rtl");
  await rtl.page.getByRole("button", { name: "Edit" }).click();
  // Right to left: the first button (Save) is at the right, the radio buttons before their labels on the right.
  const save = await rtl.page.getByRole("button", { name: "Save" }).boundingBox();
  const cancel = await rtl.page.getByRole("button", { name: "Cancel" }).boundingBox();
  expect(save?.x ?? 0).toBeGreaterThan(cancel?.x ?? 0);
  const radio = await rtl.page.getByRole("radio", { name: "Matte" }).boundingBox();
  const radioLabel = await rtl.page.locator(".crom-choice__label", { hasText: "Matte" }).boundingBox();
  expect(radio?.x ?? 0).toBeGreaterThan(radioLabel?.x ?? 0);
  await checkScreen(rtl.page, info, "fields-rtl", rtl.problems);
  await rtl.context.close();
});

/** Contrast between two colors given as rgb() or rgba() (alpha ignored). */
function contrast(one: string, two: string): number {
  const luminance = (color: string) => {
    const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
    const channel = (value: number) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const [light, dark] = [luminance(one), luminance(two)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

for (const theme of ["clean", "compact", "high-contrast"] as const) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`a checkbox and a checkbox group read as boxes, in the ${theme} theme, ${colorScheme}: disabled, and ticked plain to see`, async ({ browser }, info) => {
      const { context, page, problems } = await ada(browser, { colorScheme });
      const { path } = await jobIn(page, info, { ...JOB, ordered: true, delivered: false, rooms: ["Porch", "Shed"] });
      await page.goto(`${path}&boxes&theme=${theme}`);
      const ordered = page.getByRole("checkbox", { name: "Ordered" });
      const delivered = page.getByRole("checkbox", { name: "Delivered" });
      await expect(ordered).toBeChecked();
      await expect(ordered).toBeDisabled();
      await expect(ordered).toHaveAccessibleDescription("From the hardware store");
      await expect(delivered).not.toBeChecked();
      await expect(delivered).toBeDisabled();
      // The group: every choice a disabled box, Shed (not an option) one more.
      const rooms = page.getByRole("group", { name: "Rooms" });
      await expect(rooms).toHaveAccessibleDescription("Where the paint goes");
      for (const [room, ticked] of [["Hall", false], ["Kitchen", false], ["Porch", true], ["Shed", true]] as const) {
        const box = rooms.getByRole("checkbox", { name: room });
        await expect(box).toBeDisabled();
        if (ticked) await expect(box).toBeChecked();
        else await expect(box).not.toBeChecked();
      }
      // Paid and Days keep the default: words.
      await expect(field(page, "Paid")).toHaveText("No");
      await expect(field(page, "Days")).toHaveText("Sat, Sun");
      const look = await page.evaluate(() => {
        const style = (label: string) => {
          const box = document.querySelector(`[data-crom-field="/${label}"] input`) as HTMLInputElement;
          return getComputedStyle(box);
        };
        const surface = getComputedStyle(document.querySelector(".crom-form") as Element).backgroundColor;
        return { ticked: style("ordered").backgroundColor, empty: style("delivered").backgroundColor, border: style("delivered").borderTopColor, surface };
      });
      // The ticked box is filled dark, the empty one quietly (not the form's
      // own color, so it doesn't look like a box to click); the ticked fill
      // and the border are each told from the form, and the border from the
      // quiet fill, at 3:1 or more.
      expect(look.ticked).not.toBe(look.empty);
      expect(look.empty).not.toBe(look.surface);
      expect(contrast(look.ticked, look.empty)).toBeGreaterThanOrEqual(3);
      expect(contrast(look.ticked, look.surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(look.border, look.surface)).toBeGreaterThanOrEqual(3);
      expect(contrast(look.border, look.empty)).toBeGreaterThanOrEqual(3);
      await checkScreen(page, info, `checkbox-box-${theme}-${colorScheme}`, problems);
      await context.close();
    });
  }
}

test("fields that save at once: Done, Status with the Progress made from it, and the assignee who may then change the task", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { db, id, path } = await taskIn(adaPage.page, info);
  const bob = await personAt(browser, "bob", "/");
  const bobId = await personIdOn(bob.page);
  await familyIn(adaPage.page, db, [{ id: bobId, name: "Bob Baker" }]);

  // ?quick: Done is a checkbox that saves as soon as it is ticked, in read mode.
  await adaPage.page.goto(`${path}?quick`);
  const done = adaPage.page.getByRole("checkbox", { name: "Done" });
  await expect(done).not.toBeChecked();
  await done.check();
  await expect.poll(async () => (await content(adaPage.page, db, id))["done"]).toBe(true);
  await expect(adaPage.page.getByRole("button", { name: "Edit" })).toBeVisible();
  await checkScreen(adaPage.page, info, "7-save-on-change", adaPage.problems);

  // Status saves at once, and the Progress made from it goes in the same save.
  await adaPage.page.getByLabel("Status").selectOption("Done");
  await expect.poll(async () => (await content(adaPage.page, db, id))["progress"]).toBe(1);
  expect((await content(adaPage.page, db, id))["status"]).toBe("Done");
  await expect(field(adaPage.page, "Progress")).toHaveText("100%");

  // Assigning Bob, saved at once in read mode, lets him change the task too; no one else.
  await adaPage.page.getByRole("combobox", { name: "Assignee" }).fill("bob");
  await adaPage.page.getByRole("option", { name: "Bob Baker" }).click();
  await expect.poll(async () => (await content(adaPage.page, db, id))["assignee"]).toEqual({ id: bobId, name: "Bob Baker" });
  await expect(adaPage.page.getByRole("button", { name: "Edit" })).toBeVisible();
  const ada_ = await personIdOn(adaPage.page);
  const saved = await api<{ writers: string[] }>(adaPage.page, "GET", `/api/v0/databases/${db}/documents/${id}`);
  expect(saved.body.writers.toSorted()).toEqual([ada_, bobId].toSorted());
  await bob.page.goto(path);
  await expect(bob.page.getByRole("button", { name: "Edit" })).toBeVisible();
  await bob.context.close();
  await adaPage.context.close();
});

test("a task and its notes in one form: Bob saved the notes first", async ({ browser }, info) => {
  const adaPage = await ada(browser);
  const { db, id } = await taskIn(adaPage.page, info, { ...PORCH, status: "Open" });
  const notes = await api<{ id: string }>(adaPage.page, "POST", `/api/v0/databases/${db}/documents`, { content: { text: "Buy two cans." } });
  expect(notes.status).toBe(201);
  const path = `/group/${encodeURIComponent(db)}/${encodeURIComponent(id)}/${encodeURIComponent(notes.body.id)}`;
  await adaPage.page.goto(path);
  await expect(field(adaPage.page, "Notes")).toHaveText("Buy two cans.");
  await adaPage.page.getByRole("button", { name: "Edit" }).click();
  await adaPage.page.getByLabel("Title").fill("Paint the porch blue");
  await adaPage.page.getByLabel("Notes").fill("Buy three cans of blue.");

  const bob = await personAt(browser, "bob", path);
  await bob.page.getByRole("button", { name: "Edit" }).click();
  await bob.page.getByLabel("Notes").fill("Bob bought them.");
  await bob.page.getByRole("button", { name: "Save" }).click();
  await expect(field(bob.page, "Notes")).toHaveText("Bob bought them.");

  await adaPage.page.getByRole("button", { name: "Save" }).click();
  await expect(adaPage.page.getByRole("status").filter({ hasText: "task: saved, notes: not saved" })).toBeVisible();
  const banner = adaPage.page.locator(".crom-banner");
  await expect(banner).toHaveCount(1);
  await expect(banner.getByRole("heading")).toHaveText("Bob Baker saved this note first");
  await expect(adaPage.page.locator("[data-crom-field='/text'] .crom-field__mine")).toContainText("Your value: Buy three cans of blue.");
  await expect(adaPage.page.getByLabel("Notes")).toHaveValue("Bob bought them.");
  await expect(adaPage.page.getByLabel("Title")).toHaveValue("Paint the porch blue");
  refusalsExpected(adaPage.problems, 412);
  await checkScreen(adaPage.page, info, "group-stale", adaPage.problems);

  await adaPage.page.getByRole("button", { name: "Restore" }).click();
  await adaPage.page.getByRole("button", { name: "Save" }).click();
  await expect(field(adaPage.page, "Notes")).toHaveText("Buy three cans of blue.");
  await bob.context.close();
  await adaPage.context.close();
});
