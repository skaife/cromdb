import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import type { ConflictVersion } from "@cromdb/client";
import { CromConflictResolver, CromForm, CromFormGroup, CromTextField } from "../../src/components/index.js";
import { canonical, conflictRows, editorContent, editorRows } from "../../src/components/resolver.js";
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

const json = fc.letrec((tie) => ({
  value: fc.oneof({ depthSize: "small" }, fc.string({ maxLength: 5 }), fc.integer(), fc.boolean(), fc.constant(null), fc.array(tie("value"), { maxLength: 3 }), fc.dictionary(fc.string({ maxLength: 4 }), tie("value"), { maxKeys: 3 })),
})).value;

describe("the conflict as rows (pure)", () => {
  it("compares values as JSON with keys in any order", () => {
    fc.assert(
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

  it("gets back the content it started from through the editor, odd field names too", () => {
    const content = fc.dictionary(fc.constantFrom("title", "__proto__", "constructor", "toString", "a/b", ""), fc.oneof(json, fc.date({ noInvalidDate: true, min: new Date(0), max: new Date(Date.UTC(9999, 0)) })), { maxKeys: 6 });
    fc.assert(
      fc.property(content, (original) => {
        const built = editorContent(editorRows(original));
        expect(built.ok).toBe(true);
        if (!built.ok) return;
        expect(Object.keys(built.content)).toEqual(Object.keys(original));
        expect(canonical(built.content)).toBe(canonical(original));
      }),
    );
  });

  it("refuses JSON that doesn't parse and a date that isn't ISO 8601, by field", () => {
    const rows = editorRows({ size: 3, due: new Date("2026-12-30T00:00:00.000Z"), title: "Paint" });
    (rows[0] as { text: string }).text = "{3";
    (rows[1] as { text: string }).text = "next Tuesday";
    (rows[2] as { text: string }).text = "{not json, and fine: text}";
    const built = editorContent(rows);
    expect(built.ok).toBe(false);
    if (!built.ok) expect([...built.problems]).toEqual([
      ["size", "badJson"],
      ["due", "badDate"],
    ]);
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
