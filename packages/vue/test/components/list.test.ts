import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, ref } from "vue";
import type { StoredDocument } from "@cromdb/client";
import { CromCheckbox, CromForm, CromList, CromTextField } from "../../src/components/index.js";
import { compareValues, groupDocuments, sortDocuments } from "../../src/components/list.js";
import { FakeServer, type FakeDocument } from "../fake-server.js";
import { button, control, find, hasButton, settle, show, type, unmountShown } from "./helpers.js";

afterEach(() => {
  unmountShown();
  vi.useRealTimers();
});

type Doc = StoredDocument<Record<string, unknown>>;

/** A stored document with this content, for the pure functions. */
function doc(id: string, content: Record<string, unknown>): Doc {
  return {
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
    updatedOn: "server1",
    inConflict: false,
    access: { read: true, update: true, delete: true },
  } as Doc;
}

const ids = (documents: readonly { id: string }[]) => documents.map((document) => document.id);

describe("sorting and grouping (pure)", () => {
  const value = fc.oneof(fc.integer({ min: -50, max: 50 }), fc.string({ maxLength: 4 }), fc.boolean(), fc.constant(null), fc.constant(undefined), fc.date({ noInvalidDate: true }));

  it("sorts by a field: a total order, missing and null last either way, equal ones in the order they came, the input unchanged", async () => {
    await fc.assert(
      fc.property(fc.array(value, { maxLength: 12 }), fc.boolean(), (values, descending) => {
        const documents = values.map((v, n) => doc(`d${n}`, v === undefined ? {} : { v }));
        const before = ids(documents);
        const sorted = sortDocuments(documents, "/v", descending, "en-US");
        expect(ids(documents)).toEqual(before);
        expect(ids(sorted).sort()).toEqual([...before].sort());
        const missing = (d: Doc) => d.content["v"] === undefined || d.content["v"] === null;
        const firstMissing = sorted.findIndex(missing);
        if (firstMissing !== -1) expect(sorted.slice(firstMissing).every(missing)).toBe(true);
        for (let at = 1; at < sorted.length; at++) {
          const a = sorted[at - 1] as Doc;
          const b = sorted[at] as Doc;
          const order = compareValues(a.content["v"], b.content["v"], "en-US");
          if (!missing(a) && !missing(b)) expect(descending ? order >= 0 : order <= 0).toBe(true);
          if (order === 0) expect(Number(a.id.slice(1))).toBeLessThan(Number(b.id.slice(1)));
        }
      }),
    );
  });

  it("sorts numbers by size, dates by time, and text in the locale's order with numbers in it", () => {
    const by = (values: unknown[]) => ids(sortDocuments(values.map((v, n) => doc(`d${n}`, { v })), "/v", false, "en-US"));
    expect(by([10, 9, 100])).toEqual(["d1", "d0", "d2"]);
    expect(by([new Date(2027, 0, 1), new Date(2026, 0, 1)])).toEqual(["d1", "d0"]);
    expect(by(["item 10", "Item 9", "apple"])).toEqual(["d2", "d1", "d0"]);
  });

  it("sorts by a function, and the other way round", () => {
    const documents = [doc("a", { n: 2 }), doc("b", { n: 1 }), doc("c", { n: 3 })];
    const byN = (x: Doc, y: Doc) => Number(x.content["n"]) - Number(y.content["n"]);
    expect(ids(sortDocuments(documents, byN, false, "en-US"))).toEqual(["b", "a", "c"]);
    expect(ids(sortDocuments(documents, byN, true, "en-US"))).toEqual(["c", "a", "b"]);
  });

  it("groups: the groups named first, in their order, even empty; then other keys as met; documents in order; counts right", async () => {
    await fc.assert(
      fc.property(fc.array(fc.constantFrom("get", "got", "later", "__proto__"), { maxLength: 15 }), (keys) => {
        const documents = keys.map((key, n) => doc(`d${n}`, { key }));
        const groups = groupDocuments(documents, (d) => String(d.content["key"]), [
          { key: "get", label: "To get" },
          { key: "got", label: "Got" },
        ]);
        expect(groups.slice(0, 2).map((group) => group.label)).toEqual(["To get", "Got"]);
        const others = [...new Set(keys.filter((key) => key !== "get" && key !== "got"))];
        expect(groups.slice(2).map((group) => group.key)).toEqual(others);
        expect(groups.slice(2).map((group) => group.label)).toEqual(others);
        for (const group of groups) {
          expect(group.count).toBe(group.documents.length);
          expect(ids(group.documents)).toEqual(ids(documents.filter((d) => d.content["key"] === group.key)));
        }
        expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(keys.length);
      }),
    );
  });
});

/** A shopping list: items with text and got, in db1. */
function shoppingServer(items: [string, boolean][] = [["Milk", false], ["Bread", true], ["Apples", false], ["Eggs", false]]): FakeServer {
  const server = new FakeServer();
  server.databases.set(
    "db1",
    items.map(([text, got], n) => ({ id: `i${n}`, version: "v1", content: { kind: "item", text, got }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() })),
  );
  return server;
}

const finds = (server: FakeServer) => server.to("/api/v0/databases/db1/find");
const gets = (server: FakeServer) => server.requests.filter((request) => request.method === "GET" && /\/documents\/[^/]+$/.test(request.path));
const rowTexts = (root: ParentNode) => [...root.querySelectorAll(".crom-list__row")].map((row) => row.textContent?.trim() ?? "");

/** The shopping list grouped, each row a form whose Got checkbox saves on change. */
function shoppingList(props: Record<string, unknown> = {}) {
  return () =>
    h(
      CromList,
      {
        db: "db1",
        filter: { where: { kind: "item" } },
        mode: "all",
        sortBy: "/text",
        groupBy: (document: Doc) => (document.content["got"] === true ? "got" : "get"),
        groups: [
          { key: "get", label: "To get" },
          { key: "got", label: "Got" },
        ],
        thing: "item",
        label: "Shopping",
        ...props,
      },
      {
        row: ({ document }: { document: Doc }) =>
          h(
            CromForm,
            { db: "db1", id: document.id, thing: "item", actionBar: false, meta: false },
            { default: () => [h(CromCheckbox, { name: "/got", label: String(document.content["text"]), saveOnChange: true })] },
          ),
      },
    );
}

describe("CromList: paged", () => {
  it("shows a page at a time in the server's order, with Previous and Next", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 5);
    const { root } = await show(() => h(CromList, { db: "db1", limit: 2, title: (content: Record<string, unknown>) => `Item ${String(content["n"])}`, label: "Items" }), { server });
    expect(rowTexts(root)).toEqual(["Item 0", "Item 1"]);
    expect(find(root, "ul").getAttribute("aria-label")).toBe("Items");
    const nav = find(root, "nav");
    expect(nav.getAttribute("aria-label")).toBe("Pages");
    expect(button(nav, "Previous").disabled).toBe(true);
    expect(find(nav, ".crom-list__page").textContent).toBe("Page 1");
    button(nav, "Next").click();
    await settle();
    expect(rowTexts(root)).toEqual(["Item 2", "Item 3"]);
    button(find(root, "nav"), "Next").click();
    await settle();
    expect(rowTexts(root)).toEqual(["Item 4"]);
    expect(button(find(root, "nav"), "Next").disabled).toBe(true);
    button(find(root, "nav"), "Previous").click();
    await settle();
    expect(rowTexts(root)).toEqual(["Item 2", "Item 3"]);
  });

  it("throws at setup when asked to sort or group", async () => {
    const errors: string[] = [];
    for (const props of [{ sortBy: "/n" }, { groupBy: () => "x" }]) {
      const server = new FakeServer();
      await show(() => h(CromList, { db: "db1", ...props }), { server, plugin: {} }).catch((thrown: unknown) => errors.push(String(thrown)));
    }
    expect(errors).toHaveLength(2);
    expect(errors[0]).toMatch(/CromList: sort-by needs mode="all"/);
    expect(errors[1]).toMatch(/CromList: group-by needs mode="all"/);
  });

  it("says when there is nothing, or the empty slot", async () => {
    const plain = await show(() => h(CromList, { db: "db1" }));
    expect(find(plain.root, ".crom-list__note").textContent).toBe("There's nothing here yet.");
    unmountShown();
    const slotted = await show(() => h(CromList, { db: "db1" }, { empty: () => h("p", "No items. Add one below.") }));
    expect(slotted.root.textContent).toContain("No items. Add one below.");
  });

  it("says what failed, and tries again", async () => {
    const server = new FakeServer();
    server.addDocuments("db1", 1);
    server.interruptions.push({ ...FakeServer.error(403, "ACCESS_DENIED"), path: "/api/v0/databases/db1/find" });
    const { root } = await show(() => h(CromList, { db: "db1" }), { server });
    const alert = find(root, "[role=alert]");
    expect(alert.textContent).toContain("This list couldn't be loaded");
    expect(alert.textContent).toContain("ACCESS_DENIED (fake)");
    button(alert, "Try again").click();
    await settle();
    expect(root.querySelector("[role=alert]")).toBeNull();
    expect(rowTexts(root)).toEqual(["d0"]);
  });
});

describe("CromList: all, sorted and grouped", () => {
  it("says the server can't be reached, without the browser's words", async () => {
    const server = new FakeServer();
    server.down = true;
    const { root } = await show(() => h(CromList, { db: "db1" }), { server });
    const alert = find(root, "[role=alert]");
    expect(alert.textContent).toContain("The server can't be reached. Check the connection and try again.");
    expect(alert.textContent).not.toContain("Failed to fetch");
  });

  it("reads every match, sorts, and groups with counts in the headings, in the groups' order", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList({ limit: 2 }), { server });
    expect(finds(server)).toHaveLength(2);
    const groups = [...root.querySelectorAll(".crom-list__group")];
    expect(groups.map((group) => find(group, "h3").textContent)).toEqual(["To get (3)", "Got (1)"]);
    expect(groups.map((group) => group.getAttribute("aria-labelledby") === group.firstElementChild?.id)).toEqual([true, true]);
    expect(rowTexts(groups[0] as Element)).toEqual(["Apples", "Eggs", "Milk"]);
    expect(rowTexts(groups[1] as Element)).toEqual(["Bread"]);
    expect(root.querySelector("nav")).toBeNull();
    expect(find(root, ".crom-list__groups").getAttribute("aria-label")).toBe("Shopping");
  });

  it("takes a group-header slot, and sorts the other way round", async () => {
    const { root } = await show(
      () =>
        h(
          CromList,
          { db: "db1", mode: "all", sortBy: "/text", sortDescending: true, groupBy: () => "all", title: "/text" },
          { "group-header": ({ group, count }: { group: { label: string }; count: number }) => h("h4", `${group.label}: ${count} items`) },
        ),
      { server: shoppingServer() },
    );
    expect(find(root, "h4").textContent).toBe("all: 4 items");
    expect(rowTexts(root)).toEqual(["Milk", "Eggs", "Bread", "Apples"]);
  });

  it("gives each row's form its document: no GET, no timers, and a tick moves the row to its group with no read", async () => {
    vi.useFakeTimers();
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    expect(gets(server)).toHaveLength(0);
    // No timer left once the drafts' 300 ms writes are done: refresh-on-focus and refresh-every are off, and the forms don't check.
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(finds(server)).toHaveLength(1);
    expect(gets(server)).toHaveLength(0);

    control(root, "Milk").click();
    await settle();
    expect(server.document("db1", "i0")?.content["got"]).toBe(true);
    const groups = [...root.querySelectorAll(".crom-list__group")];
    expect(groups.map((group) => find(group, "h3").textContent)).toEqual(["To get (2)", "Got (2)"]);
    expect(rowTexts(groups[1] as Element)).toEqual(["Bread", "Milk"]);
    expect(finds(server)).toHaveLength(1);
    expect(gets(server)).toHaveLength(0);
  });

  it("shows a refused tick in its row: someone else changed the item, nothing merged, and says so", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    const milk = server.document("db1", "i0") as FakeDocument;
    server.saveDocument(milk, { ...milk.content, text: "Milk", got: false, note: "oat" });
    control(root, "Milk").click();
    await settle();
    const row = control(root, "Milk").closest(".crom-list__row") as HTMLElement;
    expect(find(row, ".crom-field__note").textContent).toBe("This changed while you were looking at it, so your change wasn't saved. Check it and change it again if you still want to.");
    expect(control<HTMLInputElement>(root, "Milk").checked).toBe(false);
    expect(server.document("db1", "i0")?.content["got"]).toBe(false);
  });

  it("says in its row when a tick is refused for access, or gets no answer, never in the server's or the browser's words", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    const note = () => find(control(root, "Milk").closest(".crom-list__row") as HTMLElement, ".crom-field__note").textContent;
    server.interruptions.push({ status: 403, json: { error: { code: "ACCESS_DENIED", message: "Principal p-1 may not update i0." } }, path: "/api/v0/databases/db1/documents/i0" });
    control(root, "Milk").click();
    await settle();
    expect(note()).toBe("You may not change this item.");
    server.down = true;
    control(root, "Milk").click();
    await settle();
    expect(note()).toBe("The server can't be reached. Check the connection and try again.");
    expect(server.document("db1", "i0")?.content["got"]).toBe(false);
  });

  it("says who already ticked it when the person ticks an item someone else just ticked: the row moves, the note goes with it", async () => {
    const server = shoppingServer();
    server.people.set("ada", "Ada Admin");
    const { root } = await show(shoppingList(), { server });
    const groups = () => [...root.querySelectorAll(".crom-list__group")];
    const milk = server.document("db1", "i0") as FakeDocument;
    server.saveDocument(milk, { ...milk.content, got: true });
    milk.updatedBy = "ada";
    control(root, "Milk").click();
    await settle();
    expect(server.document("db1", "i0")?.version).toBe("v2");
    expect(groups().map((group) => find(group, "h3").textContent)).toEqual(["To get (2)", "Got (2)"]);
    const row = control(groups()[1] as Element, "Milk").closest(".crom-list__row") as HTMLElement;
    expect(control<HTMLInputElement>(row, "Milk").checked).toBe(true);
    const note = find(row, ".crom-field__note");
    expect(note.textContent).toBe("Ada Admin already made this change.");
    expect(note.classList.contains("crom-field__note--already-made")).toBe(true);
    expect(note.getAttribute("role")).toBe("status");
    expect(finds(server)).toHaveLength(1);
  });

  it("keeps a row form's already-made banner when the row moves to its group", async () => {
    const server = shoppingServer();
    server.people.set("ada", "Ada Admin");
    const list = () =>
      h(
        CromList,
        {
          db: "db1",
          filter: { where: { kind: "item" } },
          mode: "all",
          sortBy: "/text",
          groupBy: (document: Doc) => (document.content["got"] === true ? "got" : "get"),
          groups: [
            { key: "get", label: "To get" },
            { key: "got", label: "Got" },
          ],
          thing: "item",
        },
        {
          row: ({ document }: { document: Doc }) =>
            h(CromForm, { db: "db1", id: document.id, thing: "item", meta: false }, { default: () => [h(CromCheckbox, { name: "/got", label: String(document.content["text"]) })] }),
        },
      );
    const { root } = await show(list, { server });
    const groups = () => [...root.querySelectorAll(".crom-list__group")];
    const milkRow = () => find(root, "[data-document-id='i0']");
    button(milkRow(), "Edit").click();
    await settle();
    find<HTMLInputElement>(milkRow(), "input[type=checkbox]").click();
    await settle();
    const milk = server.document("db1", "i0") as FakeDocument;
    server.saveDocument(milk, { ...milk.content, got: true });
    milk.updatedBy = "ada";
    button(milkRow(), "Save").click();
    await settle();
    expect(groups().map((group) => find(group, "h3").textContent)).toEqual(["To get (2)", "Got (2)"]);
    const moved = milkRow();
    expect(groups()[1]?.contains(moved)).toBe(true);
    expect(find(moved, ".crom-banner__title").textContent).toBe("Ada Admin already made this change");
    expect(find(moved, ".crom-banner").getAttribute("role")).toBe("status");
    button(moved, "Edit").click();
    await settle();
    expect(milkRow().querySelector(".crom-banner")).toBeNull();
  });

  it("keeps the focus on a ticked item as it moves to the other group, and on a refused one", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    const groups = () => [...root.querySelectorAll(".crom-list__group")];
    const eggs = control<HTMLInputElement>(root, "Eggs");
    eggs.focus();
    eggs.click();
    await settle();
    const movedEggs = control<HTMLInputElement>(groups()[1] as Element, "Eggs");
    expect(movedEggs.checked).toBe(true);
    expect(document.activeElement).toBe(movedEggs);
    // Someone else ticked Milk first: the tick already made moves it too, focus and all.
    const milk = server.document("db1", "i0") as FakeDocument;
    server.saveDocument(milk, { ...milk.content, got: true });
    control<HTMLInputElement>(root, "Milk").focus();
    control(root, "Milk").click();
    await settle();
    expect(document.activeElement).toBe(control(groups()[1] as Element, "Milk"));
  });

  it("sorts a row again by the version its form loaded", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    expect(rowTexts(root)).toEqual(["Apples", "Eggs", "Milk", "Bread"]);
    const apples = server.document("db1", "i2") as FakeDocument;
    server.saveDocument(apples, { ...apples.content, text: "Yogurt" });
    control(root, "Apples").click();
    await settle();
    expect(rowTexts(root).map((text) => text.replace(/This changed.*$/, ""))).toEqual(["Eggs", "Milk", "Yogurt", "Bread"]);
    expect(finds(server)).toHaveLength(1);
  });

  it("says so in its row when someone else deleted the item", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    server.databases.set("db1", (server.databases.get("db1") ?? []).filter((item) => item.id !== "i0"));
    control(root, "Milk").click();
    await settle();
    const rows = [...root.querySelectorAll(".crom-list__row")];
    expect(rows).toHaveLength(4);
    expect(find(rows[2] as Element, ".crom-banner__title").textContent).toBe("This item was deleted");
    expect(find(rows[2] as Element, ".crom-banner__text").textContent).toBe("It was deleted, or you can no longer read it.");
  });

  it("shows in its row a conflict that arrives at the version shown, and its end, at the next read; and access lost or gained", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    const refresh = async () => {
      button(find(root, ".crom-list__footer"), "Refresh").click();
      await settle();
    };
    const rowOf = (name: string) => [...root.querySelectorAll(".crom-list__row")].find((row) => row.textContent?.includes(name)) as HTMLElement;
    const banner = (name: string) => rowOf(name).querySelector(".crom-banner__title")?.textContent ?? null;
    expect(banner("Milk")).toBeNull();

    server.conflicts.set("i0", { version: "c1", versionIds: ["i0", "i0-other"] });
    await refresh();
    expect(server.document("db1", "i0")?.version).toBe("v1");
    expect(banner("Milk")).toBe("This item is in conflict");

    server.conflicts.delete("i0");
    await refresh();
    expect(banner("Milk")).toBeNull();

    const milk = server.document("db1", "i0") as FakeDocument;
    milk.access = { read: true, update: false, delete: false };
    await refresh();
    expect(rowOf("Milk").querySelector("input[type=checkbox]")).toBeNull();
    milk.access = { read: true, update: true, delete: true };
    await refresh();
    expect(control<HTMLInputElement>(root, "Milk").disabled).toBe(false);
    expect(gets(server)).toHaveLength(0);
  });

  it("reads again only when asked: the footer's Refresh, saying when it was read", async () => {
    const server = shoppingServer();
    const { root } = await show(shoppingList(), { server });
    const footer = find(root, ".crom-list__footer");
    expect(footer.textContent).toMatch(/^Updated \d{1,2}:\d{2}/);
    server.databases.get("db1")?.push({ id: "i9", version: "v1", content: { kind: "item", text: "Butter", got: false }, createdAt: new Date(0).toISOString() });
    button(footer, "Refresh").click();
    await settle();
    expect(finds(server)).toHaveLength(2);
    expect(rowTexts(root)).toContain("Butter");
  });

  it("says once, by the footer, that it couldn't check for changes, keeps the rows, and stops when a check works", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-27T14:30:00") });
    const server = shoppingServer();
    const { root } = await show(() => h(CromList, { db: "db1", mode: "all", title: "/text", refreshEvery: 30 }), { server });
    const rows = root.querySelectorAll(".crom-list__row").length;
    expect(rows).toBeGreaterThan(0);
    const status = find(root, ".crom-list__footer [role=status]");
    const said: string[] = [];
    const watcher = new MutationObserver(() => said.push(status.textContent ?? ""));
    watcher.observe(status, { childList: true, characterData: true, subtree: true });
    expect(find(root, ".crom-list__footer").textContent).toMatch(/^Updated 2:30\sPM/);

    server.down = true;
    for (let checks = 0; checks < 4; checks++) await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(find(root, ".crom-list__footer").textContent).toMatch(/^Couldn't check for changes\. Last checked at 2:30\sPM\./);
    expect(root.querySelectorAll(".crom-list__row")).toHaveLength(rows);
    expect(root.querySelector("[role=alert]")).toBeNull();
    // Four checks failed; it was said once.
    expect(said).toHaveLength(1);

    server.down = false;
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(status.textContent).toBe("");
    expect(find(root, ".crom-list__footer").textContent).toMatch(/^Updated 2:3[23]\sPM/);
    watcher.disconnect();
  });

  it("gives an app's own footer the words for a check that failed", async () => {
    const server = shoppingServer();
    const list = ref<{ refresh: () => Promise<void> } | null>(null);
    const { root } = await show(() => h(CromList, { ref: list, db: "db1", mode: "all" }, { footer: ({ checkFailed }: { checkFailed: string | null }) => h("p", { class: "mine", role: "status" }, checkFailed ?? "ok") }), { server });
    expect(find(root, ".mine").textContent).toBe("ok");
    server.down = true;
    await list.value?.refresh();
    await settle();
    expect(find(root, ".mine").textContent).toContain("Couldn't check for changes.");
  });

  it("asks who made a conflict's other version once, also when the row moves to another group", async () => {
    const server = shoppingServer();
    server.people.set("bob", "Bob Baker");
    server.conflicts.set("i0", { version: "c1", versionIds: ["i0", "i0-other"], versions: { "i0-other": { updatedBy: "bob" } } });
    const { root } = await show(shoppingList(), { server });
    const asked = () => server.to("/api/v0/databases/db1/documents/i0/conflict").length;
    const text = () => find(root, ".crom-banner__text").textContent;
    expect(text()).toBe("Bob Baker changed this item on another server at the same time.");
    expect(asked()).toBe(1);
    const refresh = async () => {
      button(find(root, ".crom-list__footer"), "Refresh").click();
      await settle();
    };
    await refresh();
    expect(asked()).toBe(1);
    // Ticked: a new version, in another group. Asked once more, not twice.
    control<HTMLInputElement>(root, "Milk").click();
    await settle();
    await refresh();
    expect(text()).toBe("Bob Baker changed this item on another server at the same time.");
    expect(asked()).toBe(2);
    // The others' conflicts are none: nothing asked for them.
    expect(server.requests.filter((request) => request.path.endsWith("/conflict"))).toHaveLength(2);
  });

  it("takes a footer slot with refreshedAt and refresh, and reads on focus or every n seconds when asked", async () => {
    vi.useFakeTimers();
    const server = shoppingServer();
    let refresh: (() => Promise<void>) | undefined;
    let when: Date | null = null;
    await show(
      () =>
        h(
          CromList,
          { db: "db1", mode: "all", refreshOnFocus: true, refreshEvery: 30 },
          {
            footer: (props: { refreshedAt: Date | null; refresh: () => Promise<void> }) => {
              refresh = props.refresh;
              when = props.refreshedAt;
              return h("p", "footer");
            },
          },
        ),
      { server },
    );
    expect(when).toBeInstanceOf(Date);
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(finds(server)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(finds(server)).toHaveLength(3);
    await refresh?.();
    expect(finds(server)).toHaveLength(4);
  });

  it("never drops a row whose form has unsaved work: it stays, and says so", async () => {
    const server = shoppingServer();
    const { root } = await show(
      () =>
        h(
          CromList,
          { db: "db1", filter: { where: { kind: "item" } }, mode: "all", sortBy: "/text", thing: "item" },
          {
            row: ({ document }: { document: Doc }) =>
              h(CromForm, { db: "db1", id: document.id, thing: "item", mode: "edit" }, { default: () => [h(CromTextField, { name: "/text", label: `Text of ${String(document.content["text"])}` })] }),
          },
        ),
      { server },
    );
    type(control(root, "Text of Milk"), "Oat milk");
    type(control(root, "Text of Eggs"), "Eggs");
    await settle();
    // Milk and Eggs no longer match (another person made them something else).
    for (const id of ["i0", "i3"]) {
      const item = server.document("db1", id) as FakeDocument;
      server.saveDocument(item, { ...item.content, kind: "chore" });
    }
    button(find(root, ".crom-list__footer"), "Refresh").click();
    await settle();
    const kept = [...root.querySelectorAll(".crom-list__row--kept")];
    expect(kept).toHaveLength(1);
    expect(find(kept[0] as Element, ".crom-list__kept").textContent).toBe(
      "This item is no longer in the list: it was deleted, changed elsewhere so it no longer belongs here, or you can no longer read it. Your unsaved changes are kept below.",
    );
    expect(control<HTMLInputElement>(root, "Text of Milk").value).toBe("Oat milk");
    // Eggs had no change of the person's: it went.
    expect(root.querySelector("[data-crom-field='/text'] input[value='Eggs']")).toBeNull();
    expect(rowTexts(root).some((text) => text.includes("Eggs"))).toBe(false);
  });
});

describe("CromList: children", () => {
  function taskWithItems(): FakeServer {
    const server = new FakeServer();
    server.databases.set("db1", [
      { id: "t1", version: "v1", content: { title: "Paint the porch" }, createdAt: "2026-12-01T10:00:00.000Z" },
      { id: "c1", version: "v1", content: { text: "Buy paint" }, createdAt: "2026-12-01T10:01:00.000Z", parentId: "t1" },
      { id: "c2", version: "v1", content: { text: "Sand the boards" }, createdAt: "2026-12-01T10:02:00.000Z", parentId: "t1" },
      { id: "x1", version: "v1", content: { text: "Someone else's" }, createdAt: "2026-12-01T10:03:00.000Z", parentId: "t2" },
    ]);
    return server;
  }

  const items = () =>
    h(
      CromList,
      { db: "db1", children: true, thing: "item", title: "/text", label: "Items" },
      {
        add: ({ parentId }: { parentId: string | null }) =>
          h("div", [
            h("p", { class: "given-parent" }, String(parentId)),
            h(CromForm, { db: "db1", thing: "item", afterSave: "reset" }, { default: () => [h(CromTextField, { name: "/text", label: "New item" })] }),
          ]),
      },
    );

  function task(id: string | null) {
    return () => h(CromForm, { db: "db1", id, thing: "task", checkEvery: false }, { default: () => [h(CromTextField, { name: "/title", label: "Title" }), items()] });
  }

  it("lists the form's children, never the form's document itself", async () => {
    const server = taskWithItems();
    const { root } = await show(task("t1"), { server });
    expect(finds(server).at(-1)?.body).toEqual({ filter: { parentId: "t1" } });
    expect(rowTexts(root)).toEqual(["Buy paint", "Sand the boards"]);
    expect(find(root, ".given-parent").textContent).toBe("t1");
  });

  it("makes a new item under the form's document in the add slot, and reads the list again", async () => {
    const server = taskWithItems();
    const { root } = await show(task("t1"), { server });
    button(root, "Edit").click();
    await settle();
    type(control(root, "New item"), "Buy brushes");
    await settle();
    // The add slot's form has its own Save.
    const add = find(root, ".crom-list__add");
    button(add, "Save").click();
    await settle();
    const made = server.databases.get("db1")?.find((document) => document.content["text"] === "Buy brushes");
    expect(made?.parentId).toBe("t1");
    expect(finds(server)).toHaveLength(2);
    expect(rowTexts(root)).toContain("Buy brushes");
    expect(control<HTMLInputElement>(root, "New item").value).toBe("");
  });

  it("says to save a new parent first, in place of the add slot, and reads nothing until then", async () => {
    const server = taskWithItems();
    const { root } = await show(task(null), { server });
    expect(find(root, ".crom-list__note--parent").textContent).toBe("Save the task first to add items here.");
    expect(root.querySelector(".crom-list__add")).toBeNull();
    expect(finds(server)).toHaveLength(0);
    type(control(root, "Title"), "Clean the gutters");
    await settle();
    button(root, "Save").click();
    await settle();
    expect(root.querySelector(".crom-list__note--parent")).toBeNull();
    expect(find(root, ".given-parent").textContent).toMatch(/^new/);
    expect(finds(server)).toHaveLength(1);
    expect(find(root, ".crom-list__note").textContent).toBe("There's nothing here yet.");
  });

  it("reads again after the parent is saved, and its rows follow the form's mode", async () => {
    const server = taskWithItems();
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "t1", thing: "task", checkEvery: false }, {
          default: () => [
            h(CromTextField, { name: "/title", label: "Title" }),
            h(CromList, { db: "db1", children: true, thing: "item" }, { row: ({ document }: { document: Doc }) => h(CromForm, { db: "db1", id: document.id, thing: "item", actionBar: false }, { default: () => [h(CromTextField, { name: "/text", label: `Item ${document.id}` })] }) }),
          ],
        }),
      { server },
    );
    expect(root.querySelectorAll(".crom-form--read")).toHaveLength(3);
    button(root, "Edit").click();
    await settle();
    expect(root.querySelectorAll(".crom-form--edit")).toHaveLength(3);
    type(control(root, "Title"), "Paint the porch white");
    await settle();
    button(root, "Save").click();
    await settle();
    expect(finds(server)).toHaveLength(2);
    expect(root.querySelectorAll(".crom-form--read")).toHaveLength(3);
    expect(gets(server).filter((request) => request.path.endsWith("/c1"))).toHaveLength(0);
  });

  it("reads again after a child is deleted in its row", async () => {
    const server = taskWithItems();
    const { root } = await show(
      () =>
        h(CromForm, { db: "db1", id: "t1", thing: "task", checkEvery: false, actionBar: false }, {
          default: () => [
            h(CromList, { db: "db1", children: true, thing: "item" }, {
              row: ({ document }: { document: Doc }) => h(CromForm, { db: "db1", id: document.id, thing: "item", allowDelete: true }, { default: () => [h(CromTextField, { name: "/text", label: `Item ${document.id}` })] }),
            }),
          ],
        }),
      { server },
    );
    const first = find(root, ".crom-list__row");
    button(first, "Delete").click();
    await settle();
    button(find(first, "dialog"), "Delete").click();
    await settle();
    expect(server.document("db1", "c1")).toBeUndefined();
    expect(finds(server)).toHaveLength(2);
    expect(root.querySelectorAll(".crom-list__row")).toHaveLength(1);
  });

  it("draws its forms as groups, not forms in a form: Enter and Save save the item alone", async () => {
    const server = taskWithItems();
    const { root } = await show(task("t1"), { server });
    button(root, "Edit").click();
    await settle();
    expect(root.querySelectorAll("form")).toHaveLength(1);
    const add = find(root, ".crom-list__add .crom-form");
    expect(add.tagName).toBe("DIV");
    expect(add.getAttribute("role")).toBe("group");
    type(control(root, "Title"), "Paint the porch white");
    type(control(root, "New item"), "Buy brushes");
    await settle();
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    control(root, "New item").dispatchEvent(enter);
    await settle();
    expect(enter.defaultPrevented).toBe(true);
    expect(server.databases.get("db1")?.some((document) => document.content["text"] === "Buy brushes")).toBe(true);
    // The task wasn't saved: its change is still there to save.
    expect(server.document("db1", "t1")?.content["title"]).toBe("Paint the porch");
    expect(control<HTMLInputElement>(root, "Title").value).toBe("Paint the porch white");
    expect(button(add, "Save").type).toBe("button");
  });

  it("must be inside a CromForm", async () => {
    await expect(show(() => h(CromList, { db: "db1", children: true }))).rejects.toThrow("CromList with children must be inside a CromForm");
  });
});

describe("CromList: a filter that changes", () => {
  it("reads again for the new filter, with nothing kept from the old", async () => {
    const server = shoppingServer();
    const got = ref(false);
    const { root } = await show(() => h(CromList, { db: "db1", mode: "all", filter: { where: { got: got.value } }, title: "/text" }), { server });
    expect(rowTexts(root)).toEqual(["Milk", "Apples", "Eggs"]);
    got.value = true;
    await settle();
    expect(rowTexts(root)).toEqual(["Bread"]);
    expect(hasButton(root, "Refresh")).toBe(true);
  });
});
