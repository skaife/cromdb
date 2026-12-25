import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, type Component } from "vue";
import {
  CromCheckbox,
  CromCheckboxGroup,
  CromComboBox,
  CromDateTimeField,
  CromField,
  CromFieldShell,
  CromForm,
  CromMultiSelect,
  CromNumberField,
  CromPersonField,
  CromRadioGroup,
  CromTagInput,
  CromTimeField,
  useCromField,
} from "../../src/components/index.js";
import { FakeServer, type FakeDocument } from "../fake-server.js";
import { button, control, find, hasButton, settle, show, shownValue, type, unmountShown } from "./helpers.js";

afterEach(() => {
  unmountShown();
  sessionStorage.clear();
});

/** One document, f1 in db1, with content. */
function server(content: Record<string, unknown>, more: Partial<FakeDocument> = {}): FakeServer {
  const fake = new FakeServer();
  fake.people.set("bob", "Bob Baker");
  fake.databases.set("db1", [{ id: "f1", version: "v1", content, createdAt: "2026-12-01T10:00:00.000Z", ...more }]);
  return fake;
}

/** A form on f1 with one field. */
const form = (field: Component, props: Record<string, unknown>, formProps: Record<string, unknown> = {}) => () =>
  h(CromForm, { db: "db1", id: "f1", checkEvery: false, ...formProps }, { default: () => [h(field, props)] });

const puts = (fake: FakeServer) => fake.requests.filter((request) => request.method === "PUT");
/** Spaces as plain spaces: Intl writes no-break spaces in some locales ("25 %"). */
const plain = (text: string) => text.replace(/\s/g, " ");
const savedContent = (fake: FakeServer, index = 0) => (puts(fake)[index]?.body as { content: Record<string, unknown> } | undefined)?.content;

async function edit(root: HTMLElement): Promise<void> {
  button(root, "Edit").click();
  await settle();
}

async function save(root: HTMLElement): Promise<void> {
  await settle();
  button(root, "Save").click();
  await settle();
}

function key(element: Element, name: string, more: KeyboardEventInit = {}): void {
  element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more }));
}

describe("CromNumberField", () => {
  it("writes numbers, percents and amounts in the locale's way", async () => {
    const content = { count: 1234.5, share: 0.25, price: 12.5, empty: null };
    const fields = () => [
      h(CromNumberField, { name: "/count", label: "Count" }),
      h(CromNumberField, { name: "/share", label: "Share", percent: true }),
      h(CromNumberField, { name: "/price", label: "Price", currency: "EUR" }),
      h(CromNumberField, { name: "/count", label: "Rounded", decimals: 0 }),
      h(CromNumberField, { name: "/empty", label: "Empty" }),
    ];
    const render = () => h(CromForm, { db: "db1", id: "f1", checkEvery: false }, { default: fields });
    const english = await show(render, { server: server(content) });
    expect(shownValue(english.root, "Count")).toBe("1,234.5");
    expect(shownValue(english.root, "Share")).toBe("25%");
    expect(shownValue(english.root, "Price")).toBe("€12.50");
    expect(shownValue(english.root, "Rounded")).toBe("1,235");
    expect(shownValue(english.root, "Empty")).toBe("Not set");
    english.unmount();

    const german = await show(render, { server: server(content), plugin: { locale: "de-DE" } });
    expect(shownValue(german.root, "Count")).toBe("1.234,5");
    expect(plain(shownValue(german.root, "Share"))).toBe("25 %");
    expect(plain(shownValue(german.root, "Price"))).toBe("12,50 €");
  });

  it("edits a percent as a percent and stores the fraction; nothing is null", async () => {
    const fake = server({ share: 0.29, count: 3 });
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "f1", checkEvery: false }, {
          default: () => [h(CromNumberField, { name: "/share", label: "Share", percent: true }), h(CromNumberField, { name: "/count", label: "Count" })],
        }),
      { server: fake },
    );
    await edit(root);
    const share = control(root, "Share");
    expect(share.type).toBe("number");
    expect(share.value).toBe("29");
    expect(share.step).toBe("any");
    expect(find(root, ".crom-field__unit").textContent).toBe("%");
    expect(share.getAttribute("aria-describedby")).toContain(find(root, ".crom-field__unit").id);
    type(share, "12.5");
    type(control(root, "Count"), "");
    await save(root);
    expect(savedContent(fake)).toEqual({ share: 0.125, count: null });
  });

  it("offers the currency's own places", async () => {
    const { root } = await show(form(CromNumberField, { name: "/price", label: "Price", currency: "EUR" }), { server: server({ price: 3 }) });
    await edit(root);
    expect(control(root, "Price").step).toBe("0.01");
  });
});

describe("CromCheckbox", () => {
  it("says Yes or No in read mode, and stores true and false", async () => {
    const fake = server({ done: false });
    const { root } = await show(form(CromCheckbox, { name: "/done", label: "Done" }), { server: fake });
    expect(shownValue(root, "Done")).toBe("No");
    await edit(root);
    const box = control(root, "Done");
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(false);
    box.click();
    await save(root);
    expect(savedContent(fake)).toEqual({ done: true });
    expect(shownValue(root, "Done")).toBe("Yes");
  });

  it("stores the values true-value and false-value give", async () => {
    const fake = server({ state: "open" });
    const { root } = await show(form(CromCheckbox, { name: "/state", label: "Closed", trueValue: "closed", falseValue: "open" }), { server: fake });
    expect(shownValue(root, "Closed")).toBe("No");
    await edit(root);
    control(root, "Closed").click();
    await save(root);
    expect(savedContent(fake)).toEqual({ state: "closed" });
  });

  const readOnly = { access: { read: true, update: false, delete: false } };

  it("shows a disabled box in read mode with read-as box, ticked or not, with its label and hint", async () => {
    const fake = server({ done: true, other: false });
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "f1", checkEvery: false }, {
          default: () => [
            h(CromCheckbox, { name: "/done", label: "Done", hint: "Ticked when bought", readAs: "box" }),
            h(CromCheckbox, { name: "/other", label: "Other", readAs: "box" }),
          ],
        }),
      { server: fake },
    );
    expect(root.querySelector("dt")).toBeNull();
    const done = control(root, "Done");
    expect([done.type, done.disabled, done.checked]).toEqual(["checkbox", true, true]);
    expect(done.getAttribute("aria-describedby")).toBe(find(root, ".crom-field__hint").id);
    expect(find(root, ".crom-field__hint").textContent).toBe("Ticked when bought");
    const other = control(root, "Other");
    expect([other.disabled, other.checked, other.hasAttribute("aria-describedby")]).toEqual([true, false, false]);
    other.click();
    await settle();
    expect(other.checked).toBe(false);
    expect(puts(fake)).toEqual([]);
    // Edit mode is the ordinary checkbox.
    await edit(root);
    expect(control(root, "Done").disabled).toBe(false);
  });

  it("says Yes or No by default, also without update access", async () => {
    const { root } = await show(form(CromCheckbox, { name: "/done", label: "Done", saveOnChange: true }), { server: server({ done: true }, readOnly) });
    expect(shownValue(root, "Done")).toBe("Yes");
    expect(root.querySelector("input")).toBeNull();
  });

  it("ticks the box by true-value and false-value, and shows any other value as text", async () => {
    const closed = await show(form(CromCheckbox, { name: "/state", label: "Closed", trueValue: "closed", falseValue: "open", readAs: "box" }), { server: server({ state: "closed" }) });
    expect(control(closed.root, "Closed").checked).toBe(true);
    unmountShown();
    const open = await show(form(CromCheckbox, { name: "/state", label: "Closed", trueValue: "closed", falseValue: "open", readAs: "box" }), { server: server({ state: "open" }) });
    expect([control(open.root, "Closed").checked, control(open.root, "Closed").disabled]).toEqual([false, true]);
    unmountShown();
    const neither = await show(form(CromCheckbox, { name: "/state", label: "Closed", trueValue: "closed", falseValue: "open", readAs: "box" }), { server: server({ state: "lost" }) });
    expect(shownValue(neither.root, "Closed")).toBe("lost");
    expect(neither.root.querySelector("input")).toBeNull();
  });

  it("saves on change with update access, and shows the disabled box without it", async () => {
    const fake = server({ done: false });
    const live = await show(form(CromCheckbox, { name: "/done", label: "Done", saveOnChange: true, readAs: "box" }), { server: fake });
    const box = control(live.root, "Done");
    expect(box.disabled).toBe(false);
    box.click();
    await settle();
    expect(savedContent(fake)).toEqual({ done: true });
    unmountShown();
    const refused = server({ done: false }, readOnly);
    const shown = await show(form(CromCheckbox, { name: "/done", label: "Done", saveOnChange: true, readAs: "box" }), { server: refused });
    const disabled = control(shown.root, "Done");
    expect([disabled.disabled, disabled.checked]).toEqual([true, false]);
    disabled.click();
    await settle();
    expect(puts(refused)).toEqual([]);
    expect(hasButton(shown.root, "Edit")).toBe(false);
  });
});

describe("CromRadioGroup", () => {
  it("is a fieldset with a legend, stores the choice, and is null with none", async () => {
    const fake = server({ size: null });
    const { root } = await show(form(CromRadioGroup, { name: "/size", label: "Size", options: ["Small", { value: 2, label: "Large" }] }), { server: fake });
    expect(shownValue(root, "Size")).toBe("Not set");
    await edit(root);
    const set = find(root, "fieldset");
    expect(find(set, "legend").textContent?.trim()).toBe("Size");
    const radios = [...set.querySelectorAll<HTMLInputElement>("input[type=radio]")];
    expect(radios).toHaveLength(2);
    expect(radios.every((radio) => !radio.checked)).toBe(true);
    radios[1]?.click();
    await save(root);
    expect(savedContent(fake)).toEqual({ size: 2 });
    expect(shownValue(root, "Size")).toBe("Large");
  });

  it("shows a value the options don't hold as one more choice", async () => {
    const { root } = await show(form(CromRadioGroup, { name: "/size", label: "Size", options: ["Small", "Large"] }), { server: server({ size: "Huge" }) });
    await edit(root);
    const labels = [...root.querySelectorAll(".crom-choice__label")].map((label) => label.textContent);
    expect(labels).toEqual(["Small", "Large", "Huge"]);
    expect(root.querySelectorAll<HTMLInputElement>("input[type=radio]")[2]?.checked).toBe(true);
  });
});

describe("CromComboBox", () => {
  const STORES = ["Corner shop", "Market", "Garden centre"];

  it("filters as the person types, and Down and Enter choose", async () => {
    const fake = server({ store: null });
    const { root } = await show(form(CromComboBox, { name: "/store", label: "Store", options: STORES }), { server: fake });
    await edit(root);
    const box = control(root, "Store");
    expect(box.getAttribute("role")).toBe("combobox");
    expect(box.getAttribute("aria-expanded")).toBe("false");
    box.focus();
    type(box, "ar");
    await settle();
    expect(box.getAttribute("aria-expanded")).toBe("true");
    const list = find(root, "[role=listbox]");
    expect(box.getAttribute("aria-controls")).toBe(list.id);
    expect([...list.querySelectorAll("[role=option]")].map((option) => option.textContent?.trim())).toEqual(["Market", "Garden centre"]);
    key(box, "ArrowDown");
    await settle();
    key(box, "ArrowDown");
    await settle();
    expect(box.getAttribute("aria-activedescendant")).toBe(list.querySelectorAll("[role=option]")[1]?.id);
    key(box, "Enter");
    await settle();
    expect(box.value).toBe("Garden centre");
    expect(box.getAttribute("aria-expanded")).toBe("false");
    await save(root);
    expect(savedContent(fake)).toEqual({ store: "Garden centre" });
  });

  it("keeps a value typed that isn't in the list, takes a label in any case as its option, and Esc closes", async () => {
    const fake = server({ store: "Market" });
    const { root } = await show(form(CromComboBox, { name: "/store", label: "Store", options: [{ value: "m", label: "Market" }, "Corner shop"] }), { server: fake });
    expect(shownValue(root, "Store")).toBe("Market");
    await edit(root);
    const box = control(root, "Store");
    expect(box.value).toBe("Market");
    type(box, "Bakery on Main Street");
    await settle();
    key(box, "Escape");
    await settle();
    expect(box.getAttribute("aria-expanded")).toBe("false");
    await save(root);
    expect(savedContent(fake)).toEqual({ store: "Bakery on Main Street" });
    await edit(root);
    type(control(root, "Store"), "market");
    await save(root);
    expect(savedContent(fake, 1)).toEqual({ store: "m" });
    await edit(root);
    type(control(root, "Store"), "");
    await save(root);
    expect(savedContent(fake, 2)).toEqual({ store: null });
  });
});

describe("CromCheckboxGroup, CromMultiSelect and CromTagInput", () => {
  const ITEMS = ["Milk", "Bread", "Eggs"];

  it("store a checkbox group's choices in the options' order, [] for none", async () => {
    const fake = server({ items: [] });
    const { root } = await show(form(CromCheckboxGroup, { name: "/items", label: "Items", options: ITEMS }), { server: fake });
    expect(shownValue(root, "Items")).toBe("Not set");
    await edit(root);
    expect(find(find(root, "fieldset"), "legend").textContent?.trim()).toBe("Items");
    const boxes = [...root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    boxes[2]?.click();
    boxes[0]?.click();
    await save(root);
    expect(savedContent(fake)).toEqual({ items: ["Milk", "Eggs"] });
    expect(shownValue(root, "Items")).toBe("Milk, Eggs");
    await edit(root);
    for (const box of root.querySelectorAll<HTMLInputElement>("input[type=checkbox]:checked")) box.click();
    await save(root);
    expect(savedContent(fake, 1)).toEqual({ items: [] });
  });

  it("show a checkbox group's choices as disabled boxes in read mode with read-as box, a value the options don't hold as one more", async () => {
    const fake = server({ items: ["Eggs", "Jam"] });
    const { root } = await show(form(CromCheckboxGroup, { name: "/items", label: "Items", options: ITEMS, hint: "What we need", readAs: "box" }), { server: fake });
    expect(root.querySelector("dt")).toBeNull();
    const fieldset = find(root, "fieldset");
    expect(find(fieldset, "legend").textContent?.trim()).toBe("Items");
    expect(fieldset.getAttribute("aria-describedby")).toBe(find(root, ".crom-field__hint").id);
    const boxes = ["Milk", "Bread", "Eggs", "Jam"].map((label) => control(root, label));
    expect(boxes.map((box) => box.checked)).toEqual([false, false, true, true]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
    boxes[0]?.click();
    await settle();
    expect(boxes[0]?.checked).toBe(false);
    expect(puts(fake)).toEqual([]);
    // Edit mode: the live boxes.
    await edit(root);
    expect(control(root, "Milk").disabled).toBe(false);
  });

  it("list a checkbox group's labels in read mode by default, and show empty boxes for none with read-as box", async () => {
    const text = await show(form(CromCheckboxGroup, { name: "/items", label: "Items", options: ITEMS }), { server: server({ items: ["Eggs"] }) });
    expect(shownValue(text.root, "Items")).toBe("Eggs");
    expect(text.root.querySelector("input")).toBeNull();
    unmountShown();
    const none = await show(form(CromCheckboxGroup, { name: "/items", label: "Items", options: ITEMS, readAs: "box" }), { server: server({ items: [] }) });
    const boxes = [...none.root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [false, true],
      [false, true],
      [false, true],
    ]);
  });

  it("move through a multi-select with the keyboard, and store in the options' order", async () => {
    const fake = server({ items: ["Bread", "Jam"] });
    const { root } = await show(form(CromMultiSelect, { name: "/items", label: "Items", options: ITEMS }), { server: fake });
    expect(shownValue(root, "Items")).toBe("Bread, Jam");
    await edit(root);
    const list = find(root, "[role=listbox]");
    expect(list.getAttribute("aria-multiselectable")).toBe("true");
    expect(list.getAttribute("aria-labelledby")).toBe(find(root, ".crom-field__label").id);
    const options = () => [...list.querySelectorAll("[role=option]")];
    expect(options().map((option) => [option.textContent?.trim(), option.getAttribute("aria-selected")])).toEqual([
      ["Milk", "false"],
      ["Bread", "true"],
      ["Eggs", "false"],
      ["Jam", "true"],
    ]);
    list.focus();
    await settle();
    expect(list.getAttribute("aria-activedescendant")).toBe(options()[1]?.id);
    key(list, "End");
    await settle();
    expect(list.getAttribute("aria-activedescendant")).toBe(options()[3]?.id);
    key(list, "Home");
    key(list, " ");
    await settle();
    key(list, "ArrowDown");
    key(list, "Enter");
    await settle();
    key(list, "ArrowDown");
    key(list, " ");
    await save(root);
    expect(savedContent(fake)).toEqual({ items: ["Milk", "Eggs", "Jam"] });
  });

  it("add tags in the order typed, take new values, and remove the last with Backspace", async () => {
    const fake = server({ tags: [] });
    const { root } = await show(form(CromTagInput, { name: "/tags", label: "Tags", options: ["garden"] }), { server: fake });
    await edit(root);
    const box = control(root, "Tags");
    for (const tag of ["paint", "garden", "paint", "weekend"]) {
      type(box, tag);
      key(box, "Enter");
      await settle();
    }
    expect([...root.querySelectorAll(".crom-tag__text")].map((tag) => tag.textContent)).toEqual(["paint", "garden", "weekend"]);
    expect(find(root, "[role=status].crom-visually-hidden").textContent).toBe("weekend added");
    key(box, "Backspace");
    await settle();
    expect(find(root, "[role=status].crom-visually-hidden").textContent).toBe("weekend removed");
    expect(button(root, "×").getAttribute("aria-label")).toBe("Remove paint");
    await save(root);
    expect(savedContent(fake)).toEqual({ tags: ["paint", "garden"] });
    expect(shownValue(root, "Tags")).toBe("paint, garden");
  });

  it("move between tags with the arrows, and remove one with Delete", async () => {
    const fake = server({ tags: ["a", "b", "c"] });
    const { root } = await show(form(CromTagInput, { name: "/tags", label: "Tags" }), { server: fake });
    await edit(root);
    const box = control(root, "Tags");
    box.focus();
    key(box, "ArrowLeft");
    const removes = () => [...root.querySelectorAll<HTMLButtonElement>(".crom-tag__remove")];
    expect(document.activeElement).toBe(removes()[2]);
    key(removes()[2] as HTMLElement, "ArrowLeft");
    expect(document.activeElement).toBe(removes()[1]);
    key(removes()[1] as HTMLElement, "Delete");
    await settle();
    expect(document.activeElement).toBe(removes()[1]);
    key(removes()[1] as HTMLElement, "ArrowRight");
    expect(document.activeElement).toBe(box);
    await save(root);
    expect(savedContent(fake)).toEqual({ tags: ["a", "c"] });
  });
});

describe("CromTimeField and CromDateTimeField", () => {
  it("store a time as 14:30, shown in the locale's way, and null for none", async () => {
    const content = { at: "14:30", none: null };
    const render = () =>
      h(CromForm, { db: "db1", id: "f1", checkEvery: false }, { default: () => [h(CromTimeField, { name: "/at", label: "At" }), h(CromTimeField, { name: "/none", label: "None" })] });
    const english = await show(render, { server: server(content) });
    expect(shownValue(english.root, "At")).toBe("2:30 PM");
    expect(shownValue(english.root, "None")).toBe("Not set");
    english.unmount();
    const fake = server(content);
    const german = await show(render, { server: fake, plugin: { locale: "de-DE" } });
    expect(shownValue(german.root, "At")).toBe("14:30");
    await edit(german.root);
    expect(control(german.root, "At").value).toBe("14:30");
    type(control(german.root, "At"), "");
    type(control(german.root, "None"), "08:05");
    await save(german.root);
    expect(savedContent(fake)).toEqual({ at: null, none: "08:05" });
  });

  it("store a datetime as a moment, edited in the time zone given and named in read mode", async () => {
    const fake = server({ starts: "2026-12-30T13:30:00.000Z" }, { fieldTypes: { "/starts": "datetime" } });
    const { root } = await show(form(CromDateTimeField, { name: "/starts", label: "Starts", timeZone: "Europe/Madrid" }), { server: fake });
    expect(shownValue(root, "Starts")).toBe("Dec 30, 2026, 2:30 PM (GMT+1)");
    await edit(root);
    const input = control(root, "Starts");
    expect(input.type).toBe("datetime-local");
    expect(input.value).toBe("2026-12-30T14:30");
    type(input, "2027-07-01T09:00");
    await save(root);
    const body = puts(fake)[0]?.body as { content: Record<string, unknown>; fieldTypes: Record<string, string> };
    expect(body.content).toEqual({ starts: "2027-07-01T07:00:00.000Z" });
    expect(body.fieldTypes).toEqual({ "/starts": "datetime" });
  });

  it("show a datetime in the locale's way in another locale too", async () => {
    const fake = server({ starts: "2026-12-30T13:30:00.000Z" }, { fieldTypes: { "/starts": "datetime" } });
    const { root } = await show(form(CromDateTimeField, { name: "/starts", label: "Starts", timeZone: "UTC" }), { server: fake, plugin: { locale: "de-DE" } });
    expect(shownValue(root, "Starts")).toBe("30.12.2026, 13:30 (UTC)");
  });
});

describe("CromPersonField", () => {
  const FAMILY = [
    { id: "bob", name: "Bob B." },
    { id: "carol", name: "Carol C." },
  ];

  it("offers the app's people and the person signed in, and stores { id, name }", async () => {
    const fake = server({ assignee: null });
    const { root } = await show(form(CromPersonField, { name: "/assignee", label: "Assignee", options: FAMILY }), { server: fake });
    expect(shownValue(root, "Assignee")).toBe("Not set");
    await edit(root);
    const box = control(root, "Assignee");
    box.focus();
    key(box, "ArrowDown");
    await settle();
    const options = [...root.querySelectorAll("[role=option]")].map((option) => option.textContent?.trim());
    expect(options).toEqual(["Bob B.", "Carol C.", "Alice (signed in)"]);
    key(box, "End");
    key(box, "ArrowUp");
    await settle();
    key(box, "Enter");
    await settle();
    expect(box.value).toBe("Bob B.");
    await save(root);
    expect(savedContent(fake)).toEqual({ assignee: { id: "bob", name: "Bob B." } });
    // Read mode: the person's name as it is now, by ID.
    expect(shownValue(root, "Assignee")).toBe("Bob Baker");
  });

  it("marks the person signed in when the app's list has them too", async () => {
    const { root } = await show(form(CromPersonField, { name: "/assignee", label: "Assignee", options: [...FAMILY, { id: "alice", name: "Alice A." }] }), {
      server: server({ assignee: null }),
    });
    await edit(root);
    type(control(root, "Assignee"), "ali");
    await settle();
    expect([...root.querySelectorAll("[role=option]")].map((option) => option.textContent?.trim())).toEqual(["Alice A. (signed in)"]);
  });

  it("shows the stored name when the person isn't known by ID, then someone not known yet", async () => {
    const render = () =>
      h(CromForm, { db: "db1", id: "f1", checkEvery: false }, {
        default: () => [h(CromPersonField, { name: "/a", label: "A", options: FAMILY }), h(CromPersonField, { name: "/b", label: "B", options: FAMILY })],
      });
    const { root } = await show(render, { server: server({ a: { id: "dave", name: "Dave D." }, b: { id: "erin" } }) });
    expect(shownValue(root, "A")).toBe("Dave D.");
    expect(shownValue(root, "B")).toBe("Someone not known yet");
  });

  it("holds a list of people with multiple, [] for none", async () => {
    const fake = server({ helpers: [{ id: "bob", name: "Bob B." }] });
    const { root } = await show(form(CromPersonField, { name: "/helpers", label: "Helpers", options: FAMILY, multiple: true }), { server: fake });
    expect(shownValue(root, "Helpers")).toBe("Bob Baker");
    await edit(root);
    const box = control(root, "Helpers");
    type(box, "car");
    await settle();
    key(box, "ArrowDown");
    key(box, "Enter");
    await settle();
    expect([...root.querySelectorAll(".crom-tag__text")].map((tag) => tag.textContent)).toEqual(["Bob B.", "Carol C."]);
    expect(box.value).toBe("");
    await save(root);
    expect(savedContent(fake)).toEqual({ helpers: [{ id: "bob", name: "Bob B." }, { id: "carol", name: "Carol C." }] });
    await edit(root);
    key(control(root, "Helpers"), "Backspace");
    await settle();
    key(control(root, "Helpers"), "Backspace");
    await save(root);
    expect(savedContent(fake, 1)).toEqual({ helpers: [] });
  });
});

describe("CromField", () => {
  it("draws the built-in field for a type, passing every other prop on", async () => {
    const { root } = await show(form(CromField, { type: "number", name: "/share", label: "Share", percent: true }), { server: server({ share: 0.5 }) });
    expect(shownValue(root, "Share")).toBe("50%");
    expect(find(root, "[data-crom-field='/share']").classList.contains("crom-field--number")).toBe(true);
  });

  it("draws the app's own field types", async () => {
    const ColorField = defineComponent({
      props: { name: { type: String, required: true }, label: { type: String, required: true } },
      setup(props) {
        const field = useCromField<string>({ name: props.name, component: "ColorField" });
        return () =>
          h(CromFieldShell, { field, label: props.label, type: "color" }, { default: () => h("input", { id: field.id, type: "color", value: field.value.value }) });
      },
    });
    const { root } = await show(form(CromField, { type: "color", name: "/color", label: "Color" }), { server: server({ color: "#336699" }), plugin: { fields: { color: ColorField } } });
    expect(shownValue(root, "Color")).toBe("#336699");
  });

  it("refuses a type it doesn't know, naming the ones it does", async () => {
    await expect(show(form(CromField, { type: "colour", name: "/color", label: "Color" }, { id: null }), { server: server({}) })).rejects.toThrow(
      'CromField has no type "colour". The types are: checkbox, checkbox-group, combobox, date, datetime, multi-select, number, person, radio, select, tags, text, textarea, time',
    );
  });
});

describe("every field", () => {
  it("takes the common props: hint, mode read, no-restore", async () => {
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "f1", checkEvery: false }, {
          default: () => [h(CromTagInput, { name: "/tags", label: "Tags", hint: "Short words" }), h(CromCheckbox, { name: "/done", label: "Done", mode: "read" })],
        }),
      { server: server({ tags: ["a"], done: true }) },
    );
    await edit(root);
    expect(find(root, ".crom-field__hint").textContent).toBe("Short words");
    expect(control(root, "Tags").getAttribute("aria-describedby")).toContain(find(root, ".crom-field__hint").id);
    expect(shownValue(root, "Done")).toBe("Yes");
    expect(hasButton(root, "Save")).toBe(true);
  });
});
