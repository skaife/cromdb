import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, ref, type VNode } from "vue";
import type { ConflictVersion } from "@cromdb/client";
import {
  CromCheckbox,
  CromCheckboxGroup,
  CromComboBox,
  CromConflictResolver,
  CromDateField,
  CromDateTimeField,
  CromField,
  CromFieldShell,
  CromForm,
  CromFormGroup,
  CromMultiSelect,
  CromNumberField,
  CromPersonField,
  CromRadioGroup,
  CromSelect,
  CromTagInput,
  CromTextArea,
  CromTextField,
  CromTimeField,
  useCromField,
} from "../../src/components/index.js";
import { canonical, conflictRows, editorContent, editorItems, valueText, type EditorRow } from "../../src/components/resolver.js";
import { FakeServer, type FakeConflict } from "../fake-server.js";
import { button, control, find, hasButton, settle, show, type, unmountShown } from "./helpers.js";

afterEach(() => unmountShown());

type Content = Record<string, unknown>;

function version(id: string, content: Content, more: Partial<ConflictVersion<Content>> = {}): ConflictVersion<Content> {
  return {
    document: {
      id,
      parentId: id,
      version: "v1",
      deleted: false,
      content,
      fieldTypes: {},
      readers: ["*"],
      writers: ["*"],
      createdAt: "2026-01-01T00:00:00.000Z",
      createdBy: "alice",
      updatedAt: "2026-01-01T00:00:00.000Z",
      updatedBy: "alice",
      updatedOn: "s1",
      inConflict: true,
      access: { read: true, update: true, delete: true },
    } as ConflictVersion<Content>["document"],
    isPrimary: false,
    authorized: true,
    deleted: false,
    ...more,
  };
}

const rowsOf = (content: Content): EditorRow[] => editorItems(content).flatMap((item) => ("row" in item ? [item.row] : []));

const json = fc.letrec((tie) => ({
  value: fc.oneof({ depthSize: "small" }, fc.string({ maxLength: 5 }), fc.integer(), fc.boolean(), fc.constant(null), fc.array(tie("value"), { maxLength: 3 }), fc.dictionary(fc.string({ maxLength: 4 }), tie("value"), { maxKeys: 3 })),
})).value;

describe("the conflict as rows (pure)", () => {
  it("compares values as JSON with keys in any order", async () => {
    await fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 4 }), json, { maxKeys: 5 }), (object) => {
        const reversed = Object.fromEntries(Object.entries(object).reverse());
        expect(canonical(reversed)).toBe(canonical(object));
      }),
    );
    expect(canonical(new Date("2026-12-24T09:30:00.000Z"))).not.toBe(canonical("2026-12-24T09:30:00.000Z"));
  });

  it("has a row per field in any kept version, marks the ones that differ, and ignores a deleting version", () => {
    const rows = conflictRows([
      version("a", { title: "Paint", tags: { b: 1, a: 2 }, due: new Date("2026-12-30T00:00:00.000Z") }, { isPrimary: true }),
      version("b", { title: "Paint it", tags: { a: 2, b: 1 }, due: new Date("2026-12-30T00:00:00.000Z"), notes: null }),
      version("c", { title: "Gone" }, { deleted: true }),
    ]);
    expect(rows.map((row) => [row.field, row.differs])).toEqual([
      ["title", true],
      ["tags", false],
      ["due", false],
      ["notes", true],
    ]);
    expect(rows[1]?.cells.map((cell) => [cell.kind, cell.text, cell.json])).toEqual([
      ["value", '{"b":1,"a":2}', true],
      ["value", '{"a":2,"b":1}', true],
      ["deleted", "", false],
    ]);
    expect(rows[3]?.cells.map((cell) => cell.kind)).toEqual(["absent", "empty", "deleted"]);
    expect(rows[2]?.cells[0]?.text).toBe("2026-12-30T00:00:00.000Z");
  });

  it("gets back the content it started from through the editor, odd field names too", async () => {
    const content = fc.dictionary(fc.constantFrom("title", "__proto__", "constructor", "toString", "a/b", ""), fc.oneof(json, fc.date({ noInvalidDate: true, min: new Date(0), max: new Date(Date.UTC(9999, 0)) })), { maxKeys: 6 });
    await fc.assert(
      fc.property(content, (original) => {
        // Every row typed again as it was: each value goes through its text.
        const built = editorContent({ ...original }, rowsOf(original).map((row) => ({ ...row, was: `${row.text}?` })));
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(Object.keys(built.content)).toEqual(Object.keys(original));
        expect(canonical(built.content)).toBe(canonical(original));
      }),
    );
  });

  it("refuses JSON that doesn't parse and a date that isn't ISO 8601, by field", () => {
    const content = { size: 3, due: new Date("2026-12-30T00:00:00.000Z"), title: "Paint" };
    const rows = rowsOf(content);
    (rows[0] as { text: string }).text = "{3";
    (rows[1] as { text: string }).text = "next Tuesday";
    (rows[2] as { text: string }).text = "{not json, and fine: text}";
    const built = editorContent(content, rows);
    expect(built.ok).toBe(false);
    if (!built.ok) expect([...built.problems]).toEqual([
      ["/size", "badJson"],
      ["/due", "badDate"],
    ]);
  });
});

describe("the conflict in the form's words (pure)", () => {
  const field = (pointer: string, format: (value: unknown) => string | null = String) => ({ pointer, label: pointer.toUpperCase(), format });
  const cells = (row: { cells: readonly { kind: string; text: string }[] } | undefined) => row?.cells.map((cell) => [cell.kind, cell.text]);

  it("puts the form's fields first, in the form's order, then the rest by name", () => {
    const rows = conflictRows([version("a", { done: true, note: "x", item: "Milk", extra: 1 }), version("b", { done: false, note: null, item: "Milk" })], [field("/item"), field("/note"), field("/done", (value) => (value === true ? "Yes" : "No")), field("/nowhere")], "Not set");
    expect(rows.map((row) => [row.field, row.labelled, row.differs])).toEqual([
      ["/ITEM", true, false],
      ["/NOTE", true, true],
      ["/DONE", true, true],
      ["extra", false, true],
    ]);
    expect(cells(rows[1])).toEqual([["value", "x"], ["unset", "Not set"]]);
    expect(cells(rows[2])).toEqual([["value", "Yes"], ["value", "No"]]);
  });

  it("shows a row's values as stored when the field would write two that differ alike", () => {
    const rounded = conflictRows([version("a", { size: 2.4 }), version("b", { size: 2.3 })], [field("/size", (value) => (value as number).toFixed(0))], "Not set");
    expect(cells(rounded[0])).toEqual([["value", "2.4"], ["value", "2.3"]]);
    const nothing = conflictRows([version("a", { note: "" }), version("b", { note: null }), version("c", {})], [field("/note")], "Not set");
    expect(cells(nothing[0])).toEqual([["value", ""], ["empty", ""], ["absent", ""]]);
    const typed = conflictRows([version("a", { size: 5 }), version("b", { size: "5" })], [field("/size")], "Not set");
    expect(cells(typed[0])).toEqual([["value", "5"], ["value", '"5"']]);
  });

  it("leaves the rest of an object the form shows a part of", () => {
    const rows = conflictRows([version("a", { address: { city: "Rome", zip: "1" } }), version("b", { address: { city: "Rome", zip: "2" } }), version("c", { address: "Rome 1" })], [field("/address/city")], "Not set");
    expect(rows.map((row) => row.pointer)).toEqual(["/address/city", "/address/zip", "/address"]);
    expect(rows[2]?.cells.map((cell) => cell.text)).toEqual(['{"city":"Rome","zip":"1"}', '{"city":"Rome","zip":"2"}', "Rome 1"]);
    // An empty object holds no fields: the whole field, so the difference shows.
    expect(conflictRows([version("a", { address: {} }), version("b", {})], [field("/address/city")], "Not set").map((row) => [row.pointer, row.differs])).toEqual([["/address", true]]);
  });

  const pointers = fc.uniqueArray(fc.constantFrom("/a", "/a/b", "/a/b/c", "/b", "/b/a", "/c", "/~1", "/"), { maxLength: 4 });
  const formats = fc.constantFrom<(value: unknown) => string | null>(valueText, () => "same", () => null, () => "", (value) => JSON.stringify(value) ?? null);
  const contents: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
    fc.constantFrom("a", "b", "c", "/", ""),
    fc.oneof(json, fc.dictionary(fc.constantFrom("a", "b", "c"), fc.oneof(json, fc.dictionary(fc.constantFrom("c", "d"), json, { maxKeys: 2 })), { maxKeys: 3 })),
    { maxKeys: 4 },
  );

  it("never leaves out a difference, and never shows two values that differ alike, whatever the form's fields", async () => {
    await fc.assert(
      fc.property(contents, contents, pointers, formats, (one, other, fields, format) => {
        const rows = conflictRows([version("a", one), version("b", other)], fields.map((pointer) => field(pointer, format)), "Not set");
        for (const key of new Set([...Object.keys(one), ...Object.keys(other)])) {
          if (Object.hasOwn(one, key) === Object.hasOwn(other, key) && canonical(one[key]) === canonical(other[key])) continue;
          const top = `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
          expect(rows.some((row) => row.differs && (row.pointer === top || row.pointer.startsWith(`${top}/`)))).toBe(true);
        }
        for (const row of rows) if (row.differs) expect(JSON.stringify(row.cells[0])).not.toBe(JSON.stringify(row.cells[1]));
      }),
      { numRuns: 1000 },
    );
  });

  it("changes nothing by showing it: content edited with any fields and left alone is the content", async () => {
    await fc.assert(
      fc.property(contents, pointers, fc.func(fc.boolean()), (content, fields, edits) => {
        const items = editorItems(content, fields.map((pointer) => ({ pointer, label: null, edits })));
        const built = editorContent(content, items.flatMap((item) => ("row" in item ? [item.row] : [])));
        expect(built.ok && JSON.stringify(built.content)).toBe(JSON.stringify(content));
      }),
    );
    // A date inside JSON stays a date when its row isn't touched.
    const inside = { log: [new Date("2026-12-30T00:00:00.000Z")] };
    expect(editorContent(inside, rowsOf(inside))).toEqual({ ok: true, content: inside });
  });
});

/** The task in conflict: version 1 (shown now, by Alice) and version 2 (by Bob), differing in title. */
function conflicted(more: Partial<FakeConflict> = {}): FakeServer {
  const server = new FakeServer();
  server.people.set("bob", "Bob Baker");
  server.databases.set("db1", [{ id: "t1", version: "v1", content: { title: "Paint the porch", size: 3 }, createdAt: "2026-12-01T10:00:00.000Z" }]);
  server.conflicts.set("t1", {
    version: "c1",
    versionIds: ["t1", "t1b"],
    versions: { t1b: { content: { title: "Paint the porch green", size: 3, notes: "Bob's" }, updatedBy: "bob" } },
    ...more,
  });
  return server;
}

const resolves = (server: FakeServer) => server.to("/api/v0/databases/db1/documents/t1/conflict/resolve");

async function resolver(server: FakeServer) {
  const resolved = vi.fn();
  const shown = await show(() => h(CromConflictResolver, { db: "db1", id: "t1", thing: "task", onResolved: resolved }), { server });
  return { ...shown, resolved };
}

/** Answers the open confirm dialog. */
async function answer(root: HTMLElement, text: string): Promise<void> {
  const dialog = find<HTMLDialogElement>(root, "dialog");
  expect(dialog.open).toBe(true);
  button(dialog, text).click();
  await settle();
}

describe("CromConflictResolver", () => {
  it("shows the versions side by side, the fields that differ marked in words", async () => {
    const { root } = await resolver(conflicted());
    expect(find(root, "h2").textContent).toBe("Resolve the conflict");
    expect(find(root, ".crom-resolver__intro").textContent).toBe(
      "This task has 2 versions you can read, shown below. The fields that differ are marked. Keep one, save new content, or delete the task. Versions you can't read aren't shown.",
    );
    expect(find(root, "caption").textContent).toBe("The versions, side by side");
    expect([...root.querySelectorAll("thead th")].map((cell) => cell.textContent)).toEqual(["Field", "Version 1 (shown now)", "Version 2"]);
    const row = (name: string) => [...root.querySelectorAll("tbody tr")].find((candidate) => candidate.querySelector("th")?.textContent?.trim().startsWith(name)) as HTMLElement;
    expect(row("By").textContent).toContain("Alice");
    expect(row("By").textContent).toContain("Bob Baker");
    expect(row("By").querySelector(".crom-resolver__differs")?.textContent).toBe("Differs");
    expect(row("title").classList.contains("crom-resolver__row--differs")).toBe(true);
    expect([...row("title").querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["Paint the porch", "Paint the porch green"]);
    expect(row("size").querySelector(".crom-resolver__differs")).toBeNull();
    expect([...row("notes").querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["(no field)", "Bob's"]);
    expect(find(root, ".crom-resolver__scroll").getAttribute("aria-labelledby")).toBe(find(root, "caption").id);
  });

  it("keeps a version, asking first; no is no", async () => {
    const { root, server, resolved } = await resolver(conflicted());
    button(root, "Keep version 2").click();
    await settle();
    expect(find(root, "dialog h2").textContent).toBe("Keep version 2?");
    await answer(root, "Cancel");
    expect(resolves(server)).toHaveLength(0);
    button(root, "Keep version 2").click();
    await settle();
    await answer(root, "Keep version 2");
    expect(resolves(server)[0]?.body).toEqual({ chooseId: "t1b" });
    expect(resolves(server)[0]?.ifMatch).toBe("c1");
    expect(resolved).toHaveBeenCalledWith("kept");
    expect(find(root, "[role=status]").textContent).toBe("The conflict is resolved.");
    expect(server.document("db1", "t1")?.content["title"]).toBe("Paint the porch green");
  });

  it("saves new content from a chosen version: text as text, the rest as JSON, refused until it parses, asking first", async () => {
    const { root, server, resolved } = await resolver(conflicted());
    button(root, "Save new content").click();
    await settle();
    const heading = find(root, ".crom-resolver__editor-title");
    expect(document.activeElement).toBe(heading);
    expect(control<HTMLSelectElement>(root, "Start from").selectedOptions[0]?.textContent).toBe("Version 1 (shown now)");
    expect(control(root, "title").value).toBe("Paint the porch");
    type(control<HTMLSelectElement>(root, "Start from"), "t1b");
    await settle();
    expect(control(root, "title").value).toBe("Paint the porch green");
    expect(control(root, "notes").value).toBe("Bob's");
    const size = control<HTMLTextAreaElement>(root, "size");
    expect(size.tagName).toBe("TEXTAREA");
    expect(find(root, `#${size.getAttribute("aria-describedby") ?? ""}`).textContent?.trim()).toBe("JSON");
    type(size, "{four");
    type(control(root, "title"), "Paint the porch sage green");
    await settle();
    button(root, "Save as the resolution").click();
    await settle();
    expect(size.getAttribute("aria-invalid")).toBe("true");
    expect(find(root, `#${size.getAttribute("aria-describedby") ?? ""}`).textContent?.trim()).toBe("This isn't valid JSON.");
    expect(find(root, ".crom-resolver__editor [role=alert]").textContent).toBe("One field needs fixing first.");
    expect(root.querySelector("dialog[open]")).toBeNull();
    type(size, "4");
    await settle();
    button(root, "Save as the resolution").click();
    await settle();
    expect(find(root, "dialog h2").textContent).toBe("Save this as the task?");
    await answer(root, "Save");
    expect(resolves(server)[0]?.body).toMatchObject({ content: { title: "Paint the porch sage green", size: 4, notes: "Bob's" }, readers: ["*"], writers: ["*"] });
    expect(resolved).toHaveBeenCalledWith("new");
  });

  it("deletes the document, asking first, the warning button not the default", async () => {
    const { root, server, resolved } = await resolver(conflicted());
    button(root, "Delete the task").click();
    await settle();
    const dialog = find(root, "dialog");
    expect(find(dialog, "h2").textContent).toBe("Delete this task?");
    expect(button(dialog, "Delete").classList.contains("crom-button--danger")).toBe(true);
    expect(button(dialog, "Cancel").hasAttribute("autofocus")).toBe(true);
    await answer(root, "Delete");
    expect(resolves(server)[0]?.body).toEqual({ delete: true });
    expect(resolved).toHaveBeenCalledWith("deleted");
    expect(server.document("db1", "t1")).toBeUndefined();
  });

  it("reads the conflict again when it changed meanwhile (STALE_VERSION), says so, and keeps new content being edited", async () => {
    const server = conflicted();
    const { root, resolved } = await resolver(server);
    button(root, "Save new content").click();
    await settle();
    type(control(root, "title"), "Mine");
    // Another version arrives meanwhile.
    server.conflicts.set("t1", {
      version: "c2",
      versionIds: ["t1", "t1b", "t1c"],
      versions: { t1b: { content: { title: "Paint the porch green" } }, t1c: { content: { title: "Paint the porch red" }, updatedBy: "bob" } },
    });
    button(root, "Keep version 2").click();
    await settle();
    await answer(root, "Keep version 2");
    expect(resolved).not.toHaveBeenCalled();
    expect(find(root, ".crom-resolver__stale").textContent).toBe(
      "The conflict changed since you opened it: another version arrived, or someone resolved it. It is shown as it is now; look again before choosing.",
    );
    expect([...root.querySelectorAll("thead th")].map((cell) => cell.textContent)).toEqual(["Field", "Version 1 (shown now)", "Version 2", "Version 3"]);
    expect(control(root, "title").value).toBe("Mine");
    button(root, "Keep version 3").click();
    await settle();
    await answer(root, "Keep version 3");
    expect(resolves(server).at(-1)?.ifMatch).toBe("c2");
    expect(resolved).toHaveBeenCalledWith("kept");
    expect(root.querySelector(".crom-resolver__stale")).toBeNull();
  });

  it("says when it is no longer in conflict", async () => {
    const server = conflicted();
    server.conflicts.clear();
    const { root } = await resolver(server);
    expect(find(root, "[role=status]").textContent).toBe("This task is no longer in conflict. Someone resolved it, or you can no longer read it.");
    expect(hasButton(root, "Delete the task")).toBe(false);
  });

  it("says when only one version can be read, and offers nothing", async () => {
    const server = conflicted({ versionIds: ["t1"] });
    const { root } = await resolver(server);
    expect(find(root, ".crom-resolver__note").textContent).toBe(
      "Only one of its versions is one you can read, so you can't resolve it here. Someone who can read the others must resolve it.",
    );
    expect(root.querySelector("button")).toBeNull();
  });

  it("shows a version that deletes the document, and one saved by someone not among its writers", async () => {
    const server = conflicted({ versions: { t1b: { deleted: true, authorized: false, updatedBy: "bob" } } });
    const { root } = await resolver(server);
    const row = (name: string) => [...root.querySelectorAll("tbody tr")].find((candidate) => candidate.querySelector("th")?.textContent?.trim().startsWith(name)) as HTMLElement;
    expect([...row("Deleted").querySelectorAll("td")].map((cell) => cell.textContent?.trim())).toEqual(["No", "This version deletes the task"]);
    expect([...row("Writer allowed").querySelectorAll("td")].map((cell) => cell.textContent?.trim())).toEqual(["Yes", "No: whoever saved it wasn't among its writers"]);
    expect(find(root, "tfoot").textContent).toContain("To keep this one, delete the task.");
    expect(hasButton(root, "Keep version 2")).toBe(false);
  });

  it("says why resolving failed, and keeps the conflict shown", async () => {
    const server = conflicted();
    const { root, resolved } = await resolver(server);
    server.interruptions.push({ ...FakeServer.error(403, "ACCESS_DENIED"), path: "/api/v0/databases/db1/documents/t1/conflict/resolve" });
    button(root, "Keep version 1").click();
    await settle();
    await answer(root, "Keep version 1");
    expect(resolved).not.toHaveBeenCalled();
    const alert = find(root, ".crom-resolver [role=alert]");
    expect(alert.textContent).toContain("The conflict wasn't resolved");
    // Not the engine's words, which name IDs.
    expect(alert.textContent).toContain("You may not change this task.");
    expect(alert.textContent).not.toContain("ACCESS_DENIED (fake)");
    expect(hasButton(root, "Keep version 2")).toBe(true);
  });
});

describe("CromConflictResolver: only what the person may do", () => {
  const taskOf = (server: FakeServer) => server.databases.get("db1")?.[0] as NonNullable<ReturnType<FakeServer["databases"]["get"]>>[number];

  it("offers someone who may not change the task no way out, and still shows the versions", async () => {
    const server = conflicted();
    taskOf(server).access = { read: true, update: false, delete: false };
    const { root } = await resolver(server);
    // Not an instruction this person can't follow: the title says what it is.
    expect(find(root, "h2").textContent).toBe("This task is in conflict");
    expect(find(root, "section").getAttribute("aria-labelledby")).toBe(find(root, "h2").id);
    expect(find(root, ".crom-resolver__intro").textContent).toBe(
      "This task has 2 versions you can read, shown below. The fields that differ are marked. Versions you can't read aren't shown.",
    );
    expect(find(root, ".crom-resolver__read-only").textContent).toBe("Only someone who may change this task can resolve it.");
    expect([...root.querySelectorAll("thead th")].map((cell) => cell.textContent)).toEqual(["Field", "Version 1 (shown now)", "Version 2"]);
    expect(root.querySelector("tfoot")).toBeNull();
    expect(root.querySelectorAll("button")).toHaveLength(0);
  });

  it("offers Keep only for a version whose writers would still admit the person, and new content only from those", async () => {
    const server = conflicted({ versions: { t1b: { content: { title: "Paint the porch green" }, updatedBy: "bob", writers: ["bob"] } } });
    const { root } = await resolver(server);
    expect(find(root, "h2").textContent).toBe("Resolve the conflict");
    expect(hasButton(root, "Keep version 1")).toBe(true);
    expect(hasButton(root, "Keep version 2")).toBe(false);
    expect(find(root, "tfoot").textContent).toContain("Keeping this one would take away the right to change the task.");
    button(root, "Save new content").click();
    await settle();
    expect([...root.querySelectorAll("select option")].map((option) => option.textContent)).toEqual(["Version 1 (shown now)"]);
  });

  it("matches writers as the server does: everyone signed in, or the person's own ID", async () => {
    const server = conflicted({ versions: { t1b: { content: { title: "Paint the porch green" }, writers: ["alice"] } } });
    taskOf(server).writers = ["*"];
    const { root } = await resolver(server);
    expect(hasButton(root, "Keep version 1")).toBe(true);
    expect(hasButton(root, "Keep version 2")).toBe(true);
  });

  it("offers everything when what the person may do couldn't be read: the server decides", async () => {
    const server = conflicted();
    server.interruptions.push({ ...FakeServer.error(503, "UNAVAILABLE"), path: "/api/v0/databases/db1/documents/t1" });
    const { root } = await resolver(server);
    expect(hasButton(root, "Keep version 1")).toBe(true);
    expect(hasButton(root, "Save new content")).toBe(true);
    expect(hasButton(root, "Delete the task")).toBe(true);
  });

  it("says the server can't be reached, without the browser's words", async () => {
    const server = conflicted();
    server.down = true;
    const { root } = await resolver(server);
    const alert = find(root, "[role=alert]");
    expect(alert.textContent).toContain("The server can't be reached. Check the connection and try again.");
    expect(alert.textContent).not.toContain("Failed to fetch");
  });
});

describe("CromConflictResolver on a narrow screen", () => {
  /** Makes every element observed this wide. */
  function width(pixels: number): void {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly report: ResizeObserverCallback) {}
        observe(target: Element): void {
          this.report([{ target, contentRect: { width: pixels } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
        }
        disconnect(): void {}
      },
    );
  }
  afterEach(() => vi.unstubAllGlobals());

  it("draws the versions one under the other, each with its differences marked and its own Keep, and no table", async () => {
    width(360);
    const server = conflicted();
    const { root } = await resolver(server);
    await settle();
    expect(root.querySelector("table")).toBeNull();
    const list = find(root, "ol.crom-resolver__stack");
    expect(list.getAttribute("aria-label")).toBe("The versions, one under the other");
    const cards = [...list.querySelectorAll(":scope > li")] as HTMLElement[];
    expect(cards.map((card) => find(card, "h3").textContent)).toEqual(["Version 1 (shown now)", "Version 2"]);
    const item = (card: HTMLElement, name: string) => [...card.querySelectorAll(".crom-resolver__item")].find((candidate) => candidate.querySelector("dt")?.textContent?.trim().startsWith(name)) as HTMLElement;
    const [first, second] = cards as [HTMLElement, HTMLElement];
    expect(item(first, "title").querySelector("dt")?.textContent).toContain("Differs");
    expect(item(first, "title").querySelector("dd")?.textContent).toBe("Paint the porch");
    expect(item(second, "title").querySelector("dd")?.textContent).toBe("Paint the porch green");
    expect(item(first, "size").querySelector("dt")?.textContent).not.toContain("Differs");
    expect(item(second, "notes").querySelector("dd")?.textContent).toBe("Bob's");
    expect(item(second, "By").textContent).toContain("Bob Baker");
    button(second, "Keep version 2").click();
    await settle();
    await answer(root, "Keep version 2");
    expect(resolves(server)).toHaveLength(1);
    expect(resolves(server)[0]?.body).toEqual({ chooseId: "t1b" });
  });

  it("keeps the table when there is room", async () => {
    width(1000);
    const { root } = await resolver(conflicted());
    await settle();
    expect(root.querySelector("table")).not.toBeNull();
    expect(root.querySelector("ol")).toBeNull();
  });
});

describe("the resolver from a form's banner", () => {
  it("opens in a dialog only when asked, for CromForm and for each document of a CromFormGroup", async () => {
    const server = conflicted();
    server.databases.get("db1")?.push({ id: "n1", version: "v1", content: { text: "Notes" }, createdAt: "2026-12-01T10:00:00.000Z" });
    const { root } = await show(
      () => [
        h(CromForm, { db: "db1", id: "t1", thing: "task", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title" })] }),
        h(CromFormGroup, { documents: { notes: ["db1", "n1"], task: ["db1", "t1"] }, things: { task: "task", notes: "note" }, checkEvery: false }, { default: () => [h(CromTextField, { name: "/text", label: "Text" })] }),
      ],
      { server },
    );
    // No dialog until one is opened.
    expect(document.body.querySelectorAll("dialog.crom-dialog--wide")).toHaveLength(0);
    const groupBanner = find(find(root, ".crom-form--group"), ".crom-banner--conflict");
    expect(find(groupBanner, ".crom-banner__title").textContent).toBe("This task is in conflict");
    button(groupBanner, "Resolve the conflict").click();
    await settle();
    const dialogs = document.body.querySelectorAll<HTMLDialogElement>("dialog.crom-dialog--wide");
    expect(dialogs).toHaveLength(1);
    const dialog = dialogs[0] as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(find(dialog, ".crom-resolver__intro").textContent).toContain("This task has 2 versions");
    button(dialog, "Close").click();
    await settle();
    expect(dialog.open).toBe(false);
    expect(resolves(server)).toHaveLength(0);
    expect(root.querySelectorAll(".crom-banner--conflict")).toHaveLength(2);
  });
});

/** The conflict's row headed name (the table), as its cells' text. */
function cellsOf(root: ParentNode, name: string): string[] {
  const row = [...root.querySelectorAll(".crom-resolver__table tbody tr")].find((candidate) => candidate.querySelector("th span")?.textContent === name);
  if (row === undefined) throw new Error(`no row ${name}`);
  return [...row.querySelectorAll("td")].map((cell) => cell.textContent?.trim() ?? "");
}
const rowNames = (root: ParentNode) => [...root.querySelectorAll(".crom-resolver__table tbody th > span:first-child")].map((name) => name.textContent).filter((name) => name !== "Differs");

/** A task in conflict with these two contents. */
function between(one: Content, other: Content): FakeServer {
  const server = conflicted({ versions: { t1b: { content: other, updatedBy: "bob" } } });
  (server.document("db1", "t1") as { content: Content }).content = one;
  return server;
}

/** Opens the resolver from a form with these fields. */
async function fromForm(server: FakeServer, fields: () => VNode[], slots: Record<string, () => VNode[]> = {}) {
  const shown = await show(() => h(CromForm, { db: "db1", id: "t1", thing: "task", checkEvery: false }, { default: fields, ...slots }), { server });
  button(shown.root, "Resolve the conflict").click();
  await settle();
  return { ...shown, dialog: find<HTMLDialogElement>(document.body, "dialog.crom-dialog--wide") };
}

async function saveResolution(dialog: HTMLElement): Promise<void> {
  button(dialog, "Save as the resolution").click();
  await settle();
  button(find(dialog, "dialog"), "Save").click();
  await settle();
}

const PRIORITIES = [
  { value: 1, label: "High" },
  { value: 2, label: "Low" },
];
const everyField = () => [
  h(CromTextField, { name: "/title", label: "Title" }),
  h(CromTextArea, { name: "/notes", label: "Notes" }),
  h(CromDateField, { name: "/due", label: "Due" }),
  h(CromTimeField, { name: "/at", label: "At" }),
  h(CromDateTimeField, { name: "/when", label: "When", timeZone: "UTC" }),
  h(CromNumberField, { name: "/progress", label: "Progress", percent: true }),
  h(CromSelect, { name: "/priority", label: "Priority", options: PRIORITIES }),
  h(CromRadioGroup, { name: "/size", label: "Size", options: ["S", "L"] }),
  h(CromComboBox, { name: "/place", label: "Place", options: [{ value: "p1", label: "Porch" }] }),
  h(CromCheckboxGroup, { name: "/days", label: "Days", options: [{ value: "mo", label: "Monday" }, { value: "tu", label: "Tuesday" }], readAs: "box" }),
  h(CromMultiSelect, { name: "/tools", label: "Tools", options: [{ value: "b", label: "Brush" }, { value: "r", label: "Roller" }] }),
  h(CromTagInput, { name: "/tags", label: "Tags" }),
  h(CromPersonField, { name: "/who", label: "Assignee", options: [] }),
  h(CromField, { type: "checkbox", name: "/done", label: "Done", readAs: "box" }),
];
const ONE: Content = {
  title: "Paint", notes: "a\nb", due: "2026-12-30", at: "14:30", when: "2026-12-30T10:00:00.000Z", progress: 0.25, priority: 1, size: "S", place: "p1", days: ["mo"], tools: ["b"], tags: ["x", "y"], who: { id: "bob", name: "Bobby" }, done: true,
};
const OTHER: Content = {
  title: "Paint it", notes: "", due: null, at: "08:00", when: "2026-12-31T10:00:00.000Z", progress: 0.5, priority: 2, size: "L", place: "Attic", days: ["mo", "tu"], tools: [], tags: [], who: { id: "zoe", name: "Zoe Z" }, done: false,
};
const everyServer = () => {
  const server = between(ONE, OTHER);
  (server.document("db1", "t1") as { fieldTypes?: Record<string, "datetime"> }).fieldTypes = { "/when": "datetime" };
  return server;
};

describe("the resolver with the form's labels and fields", () => {
  it("shows every built-in field's label, and its value as the form shows it", async () => {
    const { dialog } = await fromForm(everyServer(), everyField);
    expect(rowNames(dialog)).toEqual(["Title", "Notes", "Due", "At", "When", "Progress", "Priority", "Size", "Place", "Days", "Tools", "Tags", "Assignee", "Done"]);
    const plain = (name: string) => cellsOf(dialog, name).map((text) => text.replaceAll(/\s/g, " "));
    expect(plain("Notes")).toEqual(["a b", "Not set"]);
    expect(plain("Due")).toEqual(["Dec 30, 2026", "Not set"]);
    expect(plain("At")).toEqual(["2:30 PM", "8:00 AM"]);
    expect(plain("When")[0]).toMatch(/^Dec 30, 2026, 10:00 AM \(UTC\)$/);
    expect(plain("Progress")).toEqual(["25%", "50%"]);
    expect(plain("Priority")).toEqual(["High", "Low"]);
    expect(plain("Place")).toEqual(["Porch", "Attic"]);
    expect(plain("Days")).toEqual(["Monday", "Monday, Tuesday"]);
    expect(plain("Tools")).toEqual(["Brush", "Not set"]);
    // The person's name now, by ID; else the name stored.
    expect(plain("Assignee")).toEqual(["Bob Baker", "Zoe Z"]);
    expect(plain("Done")).toEqual(["Yes", "No"]);
  });

  it("edits new content with the form's own fields, and gives back exactly what wasn't touched", async () => {
    const server = everyServer();
    const { dialog } = await fromForm(server, everyField);
    button(dialog, "Save new content").click();
    await settle();
    expect(dialog.querySelectorAll(".crom-resolver__value--json")).toHaveLength(0);
    expect(control(dialog, "Done").type).toBe("checkbox");
    expect(control(dialog, "Done").checked).toBe(true);
    expect(control(dialog, "Due").type).toBe("date");
    expect(control<HTMLSelectElement>(dialog, "Priority").selectedOptions[0]?.textContent).toBe("High");
    // Tabbing through a field changes nothing.
    for (const input of dialog.querySelectorAll<HTMLInputElement>(".crom-resolver__editor input")) {
      input.dispatchEvent(new FocusEvent("focus"));
      input.dispatchEvent(new FocusEvent("blur"));
    }
    control(dialog, "Done").click();
    await settle();
    await saveResolution(dialog);
    expect(resolves(server)[0]?.body).toMatchObject({ content: { ...ONE, done: false }, fieldTypes: { "/when": "datetime" } });
    expect(Object.keys((resolves(server)[0]?.body as { content: Content }).content)).toEqual(Object.keys(ONE));
  });

  it("starts the fields again from another version", async () => {
    const server = everyServer();
    const { dialog } = await fromForm(server, everyField);
    button(dialog, "Save new content").click();
    await settle();
    type(control<HTMLSelectElement>(dialog, "Start from"), "t1b");
    await settle();
    expect(control(dialog, "Title").value).toBe("Paint it");
    expect(control(dialog, "Place").value).toBe("Attic");
    expect(control(dialog, "Done").checked).toBe(false);
    await saveResolution(dialog);
    expect(resolves(server)[0]?.body).toMatchObject({ content: OTHER });
  });

  it("falls back to the value as stored, shown and edited, where a field can't hold it", async () => {
    const odd: Content = { title: { en: "Paint" }, notes: "x", due: "soon", at: "25:99", when: "later", progress: "half", priority: 1, size: "S", place: 7, days: "mo", tools: "b", tags: [1], who: "bob", done: "maybe" };
    const server = between(odd, { ...odd, notes: "y" });
    const { dialog } = await fromForm(server, everyField);
    expect(cellsOf(dialog, "Assignee")).toEqual(["bob", "bob"]);
    expect(cellsOf(dialog, "Done")).toEqual(["maybe", "maybe"]);
    button(dialog, "Save new content").click();
    await settle();
    expect(control(dialog, "Title").value).toBe('{"en":"Paint"}');
    for (const [label, text] of [["Due", "soon"], ["At", "25:99"], ["When", "later"], ["Progress", "half"], ["Place", "7"], ["Days", "mo"], ["Tools", "b"], ["Tags", "[1]"], ["Assignee", "bob"], ["Done", "maybe"]] as const) {
      expect(control(dialog, label).value, label).toBe(text);
      expect(["text", "textarea"], label).toContain(control(dialog, label).type);
    }
    await saveResolution(dialog);
    expect(resolves(server)[0]?.body).toMatchObject({ content: odd });
  });

  it("shows two people who read the same, or one person stored under two names, as they are stored", async () => {
    const { dialog } = await fromForm(between({ who: { id: "bob", name: "Bob" } }, { who: { id: "bob", name: "Bobby" } }), () => [h(CromPersonField, { name: "/who", label: "Assignee", options: [] })]);
    expect(cellsOf(dialog, "Assignee")).toEqual(['{"id":"bob","name":"Bob"}', '{"id":"bob","name":"Bobby"}']);
  });

  it("puts what the form doesn't have after its fields, by name, with the editor as before", async () => {
    const server = between({ size: 3, title: "Paint", log: [1] }, { size: 4, title: "Paint" });
    const { dialog } = await fromForm(server, () => [h(CromTextField, { name: "/title", label: "Title" }), h(CromTextField, { name: "/new", label: "New" })]);
    expect(rowNames(dialog)).toEqual(["Title", "size", "log"]);
    expect(cellsOf(dialog, "log")).toEqual(["[1]", "(no field)"]);
    button(dialog, "Save new content").click();
    await settle();
    type(control<HTMLTextAreaElement>(dialog, "size"), "5");
    // A field of the form the version doesn't have can be filled in.
    type(control(dialog, "New"), "added");
    await settle();
    await saveResolution(dialog);
    expect((resolves(server)[0]?.body as { content: Content }).content).toEqual({ size: 5, title: "Paint", log: [1], new: "added" });
  });

  it("works out a derived field from what the person changes, read only", async () => {
    const server = between({ status: "Open", progress: 0.1 }, { status: "Done", progress: 1 });
    const { dialog } = await fromForm(server, () => [
      h(CromSelect, { name: "/status", label: "Status", options: ["Open", "Done"] }),
      h(CromNumberField, { name: "/progress", label: "Progress", percent: true, derive: (content: Content) => (content["status"] === "Done" ? 1 : 0) }),
    ]);
    button(dialog, "Save new content").click();
    await settle();
    const progress = () => find(dialog, ".crom-resolver__editor [data-crom-field='/progress'] dd").textContent?.trim();
    // Shown as stored until something it is made from changes.
    expect(progress()).toBe("10%");
    type(control<HTMLSelectElement>(dialog, "Status"), "1");
    await settle();
    expect(progress()).toBe("100%");
    await saveResolution(dialog);
    expect((resolves(server)[0]?.body as { content: Content }).content).toEqual({ status: "Done", progress: 1 });
  });

  it("takes an app's own fields: with CromFieldShell label, value and control; without it, or two in one component, the label at most", async () => {
    const Color = defineComponent({
      props: { name: { type: String, required: true }, label: { type: String, required: true } },
      setup(props) {
        const field = useCromField<string>({ name: props.name });
        return () => h(CromFieldShell, { field, label: props.label, format: (value: unknown) => `Color ${String(value)}` }, { default: () => h("input", { id: field.id, type: "color", value: field.value.value, onInput: (event: Event) => (field.value.value = (event.target as HTMLInputElement).value) }) });
      },
    });
    const Bare = defineComponent({
      props: { label: { type: String, required: true } },
      setup() {
        const field = useCromField<string>({ name: "/bare" });
        return () => h("p", field.value.value);
      },
    });
    const Pair = defineComponent({
      setup() {
        const a = useCromField<string>({ name: "/a" });
        const b = useCromField<string>({ name: "/b" });
        return () => [h(CromFieldShell, { field: a, label: "First" }, { default: () => h("input", { id: a.id }) }), h(CromFieldShell, { field: b, label: "Second" }, { default: () => h("input", { id: b.id }) })];
      },
    });
    const server = between({ color: "#ff0000", tint: "#111111", bare: "x", a: "1", b: "2" }, { color: "#00ff00", tint: "#222222", bare: "y", a: "1", b: "3" });
    const { dialog } = await show(() => h(CromForm, { db: "db1", id: "t1", thing: "task", checkEvery: false }, { default: () => [h(Color, { name: "/color", label: "Color" }), h(CromField, { type: "color", name: "/tint", label: "Tint" }), h(Bare, { label: "Bare" }), h(Pair)] }), { server, plugin: { fields: { color: Color } } }).then(async ({ root }) => {
      button(root, "Resolve the conflict").click();
      await settle();
      return { dialog: find(document.body, "dialog.crom-dialog--wide") };
    });
    expect(rowNames(dialog)).toEqual(["Color", "Tint", "Bare", "First", "Second"]);
    expect(cellsOf(dialog, "Color")).toEqual(["Color #ff0000", "Color #00ff00"]);
    button(dialog, "Save new content").click();
    await settle();
    expect(control(dialog, "Color").type).toBe("color");
    type(control(dialog, "Tint"), "#333333");
    type(control(dialog, "Bare"), "z");
    type(control(dialog, "Second"), "4");
    await settle();
    await saveResolution(dialog);
    expect((resolves(server)[0]?.body as { content: Content }).content).toEqual({ color: "#ff0000", tint: "#333333", bare: "z", a: "1", b: "4" });
  });

  it("takes the fields a small form gives in resolver-fields, in place of its own", async () => {
    const server = between({ item: "Milk", note: "oat", done: true }, { item: "Milk", note: "soy", done: false });
    const row = () => [h(CromCheckbox, { name: "/done", label: "Milk", hint: "oat", readAs: "box", saveOnChange: true })];
    const alone = await fromForm(server, row);
    expect(rowNames(alone.dialog)).toEqual(["Milk", "item", "note"]);
    button(alone.dialog, "Save new content").click();
    await settle();
    // The hint of a field that saves on change is about the row, not the new content.
    expect(control(alone.dialog, "Milk").hasAttribute("aria-describedby")).toBe(false);
    unmountShown();
    const { dialog } = await fromForm(server, row, { "resolver-fields": () => [h(CromTextField, { name: "/item", label: "Item" }), h(CromTextField, { name: "/note", label: "Note" }), h(CromCheckbox, { name: "/done", label: "In the cart" })] });
    expect(rowNames(dialog)).toEqual(["Item", "Note", "In the cart"]);
    button(dialog, "Save new content").click();
    await settle();
    expect(control(dialog, "In the cart").type).toBe("checkbox");
    // Drawn once to be asked, hidden from everyone.
    expect(find(dialog, ".crom-resolver > div[hidden]").querySelector("input:not([disabled])")).toBeNull();
  });

  it("goes by each document's own fields in a CromFormGroup", async () => {
    const server = between({ title: "Paint", text: "x" }, { title: "Paint it", text: "x" });
    server.databases.get("db1")?.push({ id: "n1", version: "v1", content: { text: "Notes" }, createdAt: "2026-12-01T10:00:00.000Z" });
    const { root } = await show(
      () => h(CromFormGroup, { documents: { notes: ["db1", "n1"], task: ["db1", "t1"] }, checkEvery: false }, { default: () => [h(CromTextField, { name: "/text", label: "Text" }), h(CromTextField, { name: "/title", label: "Title", doc: "task" })] }),
      { server },
    );
    button(root, "Resolve the conflict").click();
    await settle();
    const dialog = find(document.body, "dialog.crom-dialog--wide");
    expect(rowNames(dialog)).toEqual(["Title", "text"]);
    button(dialog, "Save new content").click();
    await settle();
    type(control(dialog, "Title"), "Mine");
    await settle();
    await saveResolution(dialog);
    expect((resolves(server)[0]?.body as { content: Content }).content).toEqual({ title: "Mine", text: "x" });
  });

  it("on a page of its own takes the fields in its slot, also options that come later", async () => {
    const server = between({ priority: 1 }, { priority: 2 });
    const options = ref<typeof PRIORITIES>([]);
    const { root } = await show(() => h(CromConflictResolver, { db: "db1", id: "t1", thing: "task" }, { default: () => [h("h4", "Details"), h(CromSelect, { name: "/priority", label: "Priority", options: options.value })] }), { server });
    expect(cellsOf(root, "Priority")).toEqual(["1", "2"]);
    options.value = PRIORITIES;
    await settle();
    expect(cellsOf(root, "Priority")).toEqual(["High", "Low"]);
  });
});
