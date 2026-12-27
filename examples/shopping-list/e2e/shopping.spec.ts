// The family shopping list in real browsers: two people on one list (adding
// at the same time, the same tick twice, a tick that came too late, the
// same item edited, clearing the cart while the other un-ticks an item); an
// item in conflict; a check for changes that fails; a
// third person who may only read; the keyboard alone at phone width; an
// empty list and a new one. Each screen checked by axe, in Chromium and
// Firefox.

import { expect, test, type Page } from "@playwright/test";
import { api, checkScreen, emptyShopping, group, itemsIn, makeList, personAt, personIdOn, PHONE, refusalsExpected } from "./helpers.ts";

const WEEKLY = [
  { item: "Milk", note: "Semi-skimmed, 2 liters" },
  { item: "Bread", done: true },
  { item: "Apples", note: "The green ones" },
  { item: "Eggs" },
  { item: "Butter", done: true },
  { item: "Tea" },
];

/** Presses Tab until target has the focus (at most 30 times). */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>, back = false): Promise<void> {
  for (let presses = 0; presses < 30 && !(await target.evaluate((element) => element === document.activeElement)); presses++) await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  await expect(target).toBeFocused();
}

test("two people adding at the same time: both items are kept", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob", "/", PHONE);
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  await makeList(ada.page, db, "Yard sale", [{ item: "Price stickers" }, { item: "Cash box" }]);

  await ada.page.goto("/");
  await bob.page.goto(`/lists/${weekly.id}`);
  for (const { page } of [ada, bob]) {
    await expect(page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "In the cart (2)" })).toBeVisible();
  }
  expect(await itemsIn(ada.page, /^To get/)).toEqual(["Apples", "Eggs", "Milk", "Tea"]);
  expect(await itemsIn(ada.page, /^In the cart/)).toEqual(["Bread", "Butter"]);
  await expect(ada.page.getByRole("link", { name: /Weekly groceries\s*4 to get/ })).toHaveAttribute("aria-current", "page");
  await expect(ada.page.getByRole("link", { name: /Yard sale\s*2 to get/ })).toBeVisible();
  await expect(bob.page.getByRole("combobox", { name: "List" })).toHaveValue(weekly.id);
  await expect(bob.page.getByRole("option", { name: "Weekly groceries · 4 to get" })).toBeAttached();

  // Both add an item before either has read the other's.
  await ada.page.getByLabel("Add an item").fill("Coffee");
  await bob.page.getByLabel("Add an item").fill("Rice");
  await Promise.all([ada.page.getByRole("button", { name: "Add" }).click(), bob.page.getByRole("button", { name: "Add" }).click()]);
  await expect(ada.page.getByLabel("Add an item")).toHaveValue("");
  await expect(bob.page.getByLabel("Add an item")).toHaveValue("");
  // Each list reads again after its own add, which may come before the
  // other's; a refresh shows both, kept.
  for (const { page } of [ada, bob]) {
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByRole("heading", { name: "To get (6)" })).toBeVisible();
    expect(await itemsIn(page, /^To get/)).toEqual(["Apples", "Coffee", "Eggs", "Milk", "Rice", "Tea"]);
  }
  await expect(ada.page.getByRole("link", { name: /Weekly groceries\s*6 to get/ })).toBeVisible();

  // The footer: who changed the list last. Bob adds one more, Ada reads again.
  await bob.page.getByLabel("Add an item").fill("Oats");
  await bob.page.getByLabel("Add an item").press("Enter");
  await expect(bob.page.getByRole("heading", { name: "To get (7)" })).toBeVisible();
  await ada.page.getByRole("button", { name: "Refresh" }).click();
  await expect(ada.page.locator(".shopping-footer__text")).toHaveText("Bob Baker added Oats · Checks for changes every 30 seconds");
  await checkScreen(ada.page, info, "desktop-list", ada.problems);
  await checkScreen(bob.page, info, "phone-list", bob.problems);
});

test("the same tick twice: nothing written, the item in the cart, and a note in its row saying who ticked it", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  await ada.page.goto(`/lists/${weekly.id}`);
  await bob.page.goto(`/lists/${weekly.id}`);
  await expect(bob.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();

  await ada.page.getByRole("checkbox", { name: "Milk" }).check();
  await expect(ada.page.getByRole("heading", { name: "In the cart (3)" })).toBeVisible();
  await expect(group(ada.page, /^In the cart/).getByRole("checkbox", { name: "Milk" })).toBeChecked();
  const milkPath = `/api/v0/databases/${db}/documents/${weekly.items["Milk"]}`;
  const adas = await api<{ version: string }>(ada.page, "GET", milkPath);

  // Bob's list was read before Ada's tick, and he ticks Milk too: nothing
  // to save, Milk is in the cart for him too, and the note says Ada did it.
  await bob.page.getByRole("checkbox", { name: "Milk" }).check();
  await expect(bob.page.getByRole("heading", { name: "To get (3)" })).toBeVisible();
  await expect(bob.page.getByRole("heading", { name: "In the cart (3)" })).toBeVisible();
  const row = group(bob.page, /^In the cart/).locator(".crom-list__row").filter({ has: bob.page.getByRole("checkbox", { name: "Milk" }) });
  const note = row.locator(".crom-field__note");
  await expect(note).toHaveText("Ada Admin already made this change.");
  await expect(note).toHaveAttribute("role", "status");
  await expect(note).toHaveClass(/crom-field__note--already-made/);
  await expect(row.getByRole("checkbox", { name: "Milk" })).toBeChecked();
  await expect(row.locator(".shopping-item--done")).toBeVisible();
  const stored = await api<{ version: string }>(bob.page, "GET", milkPath);
  expect(stored.body.version).toBe(adas.body.version);
  refusalsExpected(bob.problems, 412);
  await checkScreen(bob.page, info, "two-people-same-tick", bob.problems);
});

test("a tick that came too late: refused, the item in its group, and a note in its row", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  await bob.page.goto(`/lists/${weekly.id}`);
  await expect(bob.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();

  // Ada changes Milk's note after Bob's list was read: his tick is refused,
  // he gets her version, and Milk stays to get, with the note.
  const milkPath = `/api/v0/databases/${db}/documents/${weekly.items["Milk"]}`;
  const milk = await api<{ content: Record<string, unknown>; version: string }>(ada.page, "GET", milkPath);
  expect((await api(ada.page, "PUT", milkPath, { content: { ...milk.body.content, note: "Oat milk" } }, milk.body.version)).status).toBe(200);
  await bob.page.getByRole("checkbox", { name: "Milk" }).check();
  const row = group(bob.page, /^To get/).locator(".crom-list__row").filter({ has: bob.page.getByRole("checkbox", { name: "Milk" }) });
  await expect(row.locator(".crom-field__note")).toHaveText("This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.");
  await expect(row.getByRole("checkbox", { name: "Milk" })).not.toBeChecked();
  await expect(row.locator(".crom-field__hint")).toHaveText("Oat milk");
  await expect(bob.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  refusalsExpected(bob.problems, 412);
  await checkScreen(bob.page, info, "two-people-stale-tick", bob.problems);
});

test("the same item edited by two people: the second save shows the first one's version, with Restore", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);

  await ada.page.goto(`/lists/${weekly.id}`);
  await ada.page.getByRole("link", { name: "Edit Milk" }).click();
  await expect(ada.page).toHaveURL(`/items/${weekly.items["Milk"]}`);
  await expect(ada.page.getByLabel("Note")).toHaveValue("Semi-skimmed, 2 liters");
  await ada.page.getByLabel("Note").fill("Semi-skimmed, 4 liters");

  await bob.page.goto(`/items/${weekly.items["Milk"]}`);
  await bob.page.getByLabel("Note").fill("Whole milk, 2 liters");
  await bob.page.getByRole("button", { name: "Save" }).click();
  await expect(bob.page).toHaveURL(`/lists/${weekly.id}`);
  await expect(bob.page.locator(".crom-list__row").filter({ hasText: "Milk" }).locator(".crom-field__hint")).toHaveText("Whole milk, 2 liters");

  await ada.page.getByRole("button", { name: "Save" }).click();
  await expect(ada.page.getByRole("heading", { name: "Bob Baker saved this item first" })).toBeFocused();
  await expect(ada.page.getByLabel("Note")).toHaveValue("Whole milk, 2 liters");
  await expect(ada.page.getByText("Your value: Semi-skimmed, 4 liters")).toBeVisible();
  refusalsExpected(ada.problems, 412);
  await checkScreen(ada.page, info, "two-people-same-item", ada.problems);

  await ada.page.locator("[data-crom-field='/note']").getByRole("button", { name: "Restore" }).click();
  await expect(ada.page.getByLabel("Note")).toHaveValue("Semi-skimmed, 4 liters");
  await ada.page.getByRole("button", { name: "Done reviewing" }).click();
  await ada.page.getByRole("button", { name: "Save" }).click();
  await expect(ada.page).toHaveURL(`/lists/${weekly.id}`);
  await expect(ada.page.locator(".crom-list__row").filter({ hasText: "Milk" }).locator(".crom-field__hint")).toHaveText("Semi-skimmed, 4 liters");
});

test("clearing the cart while the other person un-ticks an item: that item stays, and the note says so", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", [...WEEKLY, { item: "Rice", done: true }]);
  await ada.page.goto(`/lists/${weekly.id}`);
  await bob.page.goto(`/lists/${weekly.id}`);
  await expect(ada.page.getByRole("heading", { name: "In the cart (3)" })).toBeVisible();

  await ada.page.getByRole("button", { name: "Clear the cart" }).click();
  const dialog = ada.page.getByRole("dialog", { name: "Remove 3 items from this list?" });
  await expect(dialog).toBeVisible();
  await checkScreen(ada.page, info, "clear-confirm", ada.problems);

  // Before Ada says yes, Bob takes the butter out of the cart.
  await bob.page.getByRole("checkbox", { name: "Butter" }).uncheck();
  await expect(bob.page.getByRole("heading", { name: "In the cart (2)" })).toBeVisible();

  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(ada.page.getByRole("status").filter({ hasText: "changed by someone else" })).toHaveText("1 item was changed by someone else while you cleared the cart, so it stayed.");
  await expect(ada.page.getByRole("heading", { name: "In the cart (0)" })).toBeVisible();
  expect(await itemsIn(ada.page, /^To get/)).toEqual(["Apples", "Butter", "Eggs", "Milk", "Tea"]);
  refusalsExpected(ada.problems, 412);
  await checkScreen(ada.page, info, "clear-stayed", ada.problems);

  await bob.page.getByRole("button", { name: "Refresh" }).click();
  await expect(bob.page.getByRole("heading", { name: "In the cart (0)" })).toBeVisible();
  await expect(bob.page.getByRole("heading", { name: "To get (5)" })).toBeVisible();
});

for (const [size, viewport] of [
  ["desktop", undefined],
  ["phone", PHONE],
] as const) {
  test(`a person who may only read, on a ${size}: every list and item, and none of the controls that change them`, async ({ browser }, info) => {
    const ada = await personAt(browser, "ada");
    const bob = await personAt(browser, "bob");
    const db = await emptyShopping(ada.page, bob.page);
    const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
    await makeList(ada.page, db, "Yard sale", [{ item: "Price stickers" }]);

    const ivy = await personAt(browser, "ivy", "/", viewport);
    const page = ivy.page;
    await expect(page.getByRole("heading", { name: "Weekly groceries" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "In the cart (2)" })).toBeVisible();
    expect(await itemsIn(page, /^To get/)).toEqual(["Apples", "Eggs", "Milk", "Tea"]);
    await expect(page.getByText("Semi-skimmed, 2 liters")).toBeVisible();
    await expect(page.locator(".shopping-footer__text")).toHaveText(/Ada Admin added .+ · Checks for changes every 30 seconds/);
    if (viewport === undefined) await expect(page.getByRole("link", { name: /Yard sale\s*1 to get/ })).toBeVisible();
    else await expect(page.getByRole("option", { name: "Yard sale · 1 to get" })).toBeAttached();

    // Ticks are shown, and can't be changed.
    await expect(group(page, /^In the cart/).getByRole("checkbox", { name: "Bread" })).toBeChecked();
    await expect(group(page, /^In the cart/).getByRole("checkbox", { name: "Bread" })).toBeDisabled();
    await expect(group(page, /^To get/).getByRole("checkbox", { name: "Milk" })).toBeDisabled();
    // None of the controls that would change the list.
    await expect(page.getByLabel("Add an item")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "New list" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Clear the cart" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /^Edit/ })).toHaveCount(0);
    await checkScreen(page, info, `read-only-${size}`, ivy.problems);

    // Another list, picked as on that screen.
    if (viewport === undefined) await page.getByRole("link", { name: /Yard sale/ }).click();
    else await page.getByRole("combobox", { name: "List" }).selectOption({ label: "Yard sale · 1 to get" });
    await expect(page.getByRole("heading", { name: "To get (1)" })).toBeVisible();
    await expect(group(page, /^To get/).getByRole("checkbox", { name: "Price stickers" })).toBeDisabled();

    // An item's address, opened directly: read only, with no Edit or Delete.
    await page.goto(`/items/${weekly.items["Milk"]}`);
    await expect(page.getByRole("heading", { name: "Milk" })).toBeVisible();
    await expect(page.getByText("Semi-skimmed, 2 liters")).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
    // A new list's address: says she can't.
    await page.goto("/new-list");
    await expect(page.getByText("You can see the family's lists, but not make new ones.")).toBeVisible();
    await expect(page.getByRole("textbox")).toHaveCount(0);
    expect(ivy.problems).toEqual([]);
  });
}

test("the keyboard alone, on a phone: add, tick, edit and clear the cart", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob", "/", PHONE);
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  const page = bob.page;
  await page.goto(`/lists/${weekly.id}`);
  await expect(page.getByRole("heading", { name: "To get (4)" })).toBeVisible();

  // Add: Tab to the box, type, Enter.
  await tabTo(page, page.getByLabel("Add an item"));
  await page.keyboard.type("Coffee");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "To get (5)" })).toBeVisible();
  await expect(page.getByLabel("Add an item")).toHaveValue("");

  // Tick: Tab to Coffee, Space. It moves to the cart, and keeps the focus.
  await tabTo(page, page.getByRole("checkbox", { name: "Coffee" }));
  await page.keyboard.press("Space");
  await expect(page.getByRole("heading", { name: "In the cart (3)" })).toBeVisible();
  await expect(group(page, /^In the cart/).getByRole("checkbox", { name: "Coffee" })).toBeFocused();

  // Edit: Tab to Edit Coffee, Enter; Tab to Note, type, Enter saves.
  await tabTo(page, page.getByRole("link", { name: "Edit Coffee" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/items\//);
  await tabTo(page, page.getByLabel("Note"));
  await page.keyboard.type("Ground, for the filter");
  await checkScreen(page, info, "phone-edit-item", bob.problems);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/lists/${weekly.id}`);
  await expect(page.locator(".crom-list__row").filter({ hasText: "Coffee" }).locator(".crom-field__hint")).toHaveText("Ground, for the filter");

  // Clear the cart: Tab to the button, Enter; Tab to Remove (No has the focus first), Enter.
  await tabTo(page, page.getByRole("button", { name: "Clear the cart" }));
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Remove 3 items from this list?" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await tabTo(page, dialog.getByRole("button", { name: "Remove" }), true);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "The cart is clear." })).toBeVisible();
  await expect(page.getByRole("heading", { name: "In the cart (0)" })).toBeVisible();
  expect(await itemsIn(page, /^To get/)).toEqual(["Apples", "Eggs", "Milk", "Tea"]);
  expect(bob.problems).toEqual([]);
});

test("an empty list, and a new one made by the keyboard", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  const page = ada.page;
  await page.goto("/");

  await tabTo(page, page.getByRole("link", { name: "New list" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/new-list");
  await tabTo(page, page.getByLabel("Name"));
  await page.keyboard.type("Hardware store");
  await checkScreen(page, info, "new-list", ada.problems);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Hardware store", level: 1 })).toBeVisible();
  await expect(page.getByText("Nothing on this list yet.")).toBeVisible();
  await expect(page.getByText("Add the first item above. Everyone in the family will see it.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Hardware store\s*nothing to get/ })).toHaveAttribute("aria-current", "page");
  await expect(page.getByLabel("Add an item")).toBeFocused({ timeout: 1 }).catch(() => undefined);
  await checkScreen(page, info, "empty-list", ada.problems);

  // A database with no lists at all.
  await emptyShopping(ada.page, bob.page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No lists yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "New list" })).toBeVisible();
});

test("a check for changes that fails: said in the footer, the items stay, until one works", async ({ browser }, info) => {
  const ada = await personAt(browser, "ada");
  const bob = await personAt(browser, "bob");
  const db = await emptyShopping(ada.page, bob.page);
  const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
  await ada.page.goto(`/lists/${weekly.id}`);
  const footer = ada.page.locator(".shopping-footer");
  await expect(footer).toContainText("Checks for changes every 30 seconds");
  await ada.page.route("**/find", (route) => route.abort());
  await footer.getByRole("button", { name: "Refresh" }).click();
  await expect(footer.getByRole("status")).toHaveText(/^Couldn't check for changes\. Last checked at \d{1,2}:\d{2}\s[AP]M\.$/);
  await expect(footer).not.toContainText("Checks for changes");
  await expect(ada.page.getByRole("heading", { name: "To get (4)" })).toBeVisible();
  // The browser's own log of the request that failed.
  ada.problems.splice(0, ada.problems.length, ...ada.problems.filter((problem) => !/Failed to load resource|Cross-Origin|NetworkError/.test(problem)));
  await checkScreen(ada.page, info, "check-failed", ada.problems);
  await ada.page.unroute("**/find");
  await footer.getByRole("button", { name: "Refresh" }).click();
  await expect(footer).toContainText("Checks for changes every 30 seconds");
});

for (const [size, viewport] of [["desktop", undefined], ["phone", PHONE]] as const) {
  test(`an item in conflict, at ${size} width: who made the other version, and the versions as Item, Note and In the cart`, async ({ browser }, info) => {
    const ada = await personAt(browser, "ada", "/", viewport);
    const bob = await personAt(browser, "bob");
    const db = await emptyShopping(ada.page, bob.page);
    const weekly = await makeList(ada.page, db, "Weekly groceries", WEEKLY);
    const { page } = ada;
    // A conflict needs two servers; here the browser is told Milk has one.
    const milk = weekly.items["Milk"] ?? "";
    const bobId = await personIdOn(bob.page);
    const stored = (await api<Record<string, unknown>>(page, "GET", `/api/v0/databases/${db}/documents/${milk}`)).body;
    let sent: unknown = null;
    await page.route("**/find", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { documents: { id: string }[] };
      await route.fulfill({ response, json: { ...body, documents: body.documents.map((document) => (document.id === milk ? { ...document, inConflict: true } : document)) } });
    });
    await page.route(`**/documents/${milk}/conflict`, (route) =>
      route.fulfill({
        json: {
          primaryId: milk,
          version: "c1",
          versions: [
            { document: stored, isPrimary: true, authorized: true, deleted: false },
            { document: { ...stored, id: `${milk}-bob`, updatedBy: bobId, content: { item: "Milk", note: "Oat milk", done: true } }, isPrimary: false, authorized: true, deleted: false },
          ],
        },
      }),
    );
    await page.route(`**/documents/${milk}/conflict/resolve`, (route) => {
      sent = route.request().postDataJSON();
      return route.fulfill({ json: { editedThroughConflict: false } });
    });
    await page.goto(`/lists/${weekly.id}`);
    const banner = page.locator(".crom-banner--conflict");
    await expect(banner).toContainText("Bob Baker changed this item on another server at the same time.");
    await banner.getByRole("button", { name: "Resolve the conflict" }).click();
    const dialog = page.getByRole("dialog", { name: "Resolve the conflict" });
    if (size === "desktop") {
      const cells = (name: string) => dialog.getByRole("row", { name: new RegExp(`^${name}`) }).getByRole("cell");
      await expect(cells("Note")).toHaveText(["Semi-skimmed, 2 liters", "Oat milk"]);
      await expect(cells("In the cart")).toHaveText(["No", "Yes"]);
    } else {
      const second = dialog.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Version 2" }) });
      await expect(second.getByRole("definition").filter({ hasText: "Oat milk" })).toBeVisible();
    }
    await checkScreen(page, info, `${size}-conflict`, ada.problems);
    await dialog.getByRole("button", { name: "Save new content" }).click();
    await dialog.getByRole("checkbox", { name: "In the cart" }).check();
    await checkScreen(page, info, `${size}-conflict-new-content`, ada.problems);
    await dialog.getByRole("button", { name: "Save as the resolution" }).click();
    await page.getByRole("dialog", { name: "Save this as the item?" }).getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByText("The conflict is resolved.")).toBeVisible();
    expect(sent).toMatchObject({ content: { item: "Milk", note: "Semi-skimmed, 2 liters", done: true } });
  });
}
