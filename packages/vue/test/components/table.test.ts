import { afterEach, describe, expect, it } from "vitest";
import { h, ref } from "vue";
import type { StoredDocument } from "@cromdb/client";
import { CromCheckbox, CromForm, CromTable, type TableColumn } from "../../src/components/index.js";
import { FakeServer, type FakeDocument } from "../fake-server.js";
import { button, control, find, settle, show, unmountShown } from "./helpers.js";

afterEach(() => unmountShown());

type Doc = StoredDocument<Record<string, unknown>>;

function tasksServer(): FakeServer {
  const server = new FakeServer();
  const tasks: [string, string | null, number][] = [
    ["Paint the porch", "2026-12-30", 3],
    ["Clean the gutters", "2026-12-28", 1],
    ["Fix the gate", null, 2],
    ["Buy paint", "2027-01-04", 5],
  ];
  server.databases.set(
    "db1",
    tasks.map(([title, due, size], n) => ({ id: `t${n}`, version: "v1", content: { title, due, size }, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString() })),
  );
  return server;
}

const COLUMNS: TableColumn[] = [
  { field: "/title", label: "Title", sortable: true },
  { field: "/due", label: "Due", sortable: true, format: (value) => (value === null ? "No date" : String(value)) },
  { field: "/size", label: "Size" },
];

const bodyRows = (root: ParentNode) => [...root.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("th, td:not(.crom-table__check)")].map((cell) => cell.textContent?.trim() ?? ""));
const checkbox = (root: ParentNode, label: string) => {
  const found = [...root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((input) => input.getAttribute("aria-label") === label);
  if (found === undefined) throw new Error(`no checkbox "${label}"`);
  return found;
};

describe("CromTable", () => {
  it("is a real table: caption, column headings, the first cell a row heading, a slot per cell", async () => {
    const { root } = await show(
      () => h(CromTable, { db: "db1", columns: COLUMNS, caption: "Tasks" }, { "cell-size": ({ value, document }: { value: unknown; document: Doc }) => h("strong", `${String(value)} (${document.id})`) }),
      { server: tasksServer() },
    );
    expect(find(root, "caption").textContent).toBe("Tasks");
    expect([...root.querySelectorAll("thead th")].map((cell) => [cell.getAttribute("scope"), cell.textContent?.trim()])).toEqual([
      ["col", "Title"],
      ["col", "Due"],
      ["col", "Size"],
    ]);
    expect(find(root, "tbody th").getAttribute("scope")).toBe("row");
    expect(bodyRows(root)[0]).toEqual(["Paint the porch", "2026-12-30", "3 (t0)"]);
    expect(bodyRows(root)[2]).toEqual(["Fix the gate", "No date", "2 (t2)"]);
    // Paged: the headings don't sort.
    expect(root.querySelector(".crom-table__sort")).toBeNull();
    expect(find(root, ".crom-table__scroll").getAttribute("aria-labelledby")).toBe(find(root, "caption").id);
  });

  it("takes its name from label when it has no caption", async () => {
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, label: "Tasks" }), { server: tasksServer() });
    expect(root.querySelector("caption")).toBeNull();
    expect(find(root, "table").getAttribute("aria-label")).toBe("Tasks");
  });

  it("pages with Previous and Next", async () => {
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, limit: 3, label: "Tasks" }), { server: tasksServer() });
    expect(bodyRows(root)).toHaveLength(3);
    button(find(root, "nav"), "Next").click();
    await settle();
    expect(bodyRows(root).map((row) => row[0])).toEqual(["Buy paint"]);
  });

  it("sorts by a sortable heading in mode all, saying how with aria-sort, missing values last", async () => {
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, mode: "all", label: "Tasks" }), { server: tasksServer() });
    const headings = () => [...root.querySelectorAll("thead th")];
    expect(headings().map((cell) => cell.getAttribute("aria-sort"))).toEqual([null, null, null]);
    expect(root.querySelectorAll(".crom-table__sort")).toHaveLength(2);
    button(headings()[1] as Element, "Due↕").click();
    await settle();
    expect(headings()[1]?.getAttribute("aria-sort")).toBe("ascending");
    expect(bodyRows(root).map((row) => row[1])).toEqual(["2026-12-28", "2026-12-30", "2027-01-04", "No date"]);
    button(headings()[1] as Element, "Due▲").click();
    await settle();
    expect(headings()[1]?.getAttribute("aria-sort")).toBe("descending");
    expect(bodyRows(root).map((row) => row[1])).toEqual(["2027-01-04", "2026-12-30", "2026-12-28", "No date"]);
    button(headings()[0] as Element, "Title↕").click();
    await settle();
    expect(headings().map((cell) => cell.getAttribute("aria-sort"))).toEqual(["ascending", null, null]);
    expect(bodyRows(root).map((row) => row[0])).toEqual(["Buy paint", "Clean the gutters", "Fix the gate", "Paint the porch"]);
  });

  it("starts sorted by sort-by, and throws for sort-by in paged mode", async () => {
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, mode: "all", sortBy: "/size", sortDescending: true, label: "Tasks" }), { server: tasksServer() });
    expect(bodyRows(root).map((row) => row[2])).toEqual(["5", "3", "2", "1"]);
    await expect(show(() => h(CromTable, { db: "db1", columns: COLUMNS, sortBy: "/size", label: "Tasks" }))).rejects.toThrow('CromTable: sort-by needs mode="all"');
  });

  it("selects rows with checkboxes bound to selected, and selects all, saying how many", async () => {
    const changes: string[][] = [];
    const { root } = await show(
      () => h(CromTable, { db: "db1", columns: COLUMNS, mode: "all", selectable: true, label: "Tasks", onSelectionChanged: (ids: string[]) => changes.push(ids) }),
      { server: tasksServer() },
    );
    const status = find(root, ".crom-table__selected");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent?.trim()).toBe("No rows selected");
    const all = checkbox(root, "Select all 4 rows");
    expect(all.closest("th")?.getAttribute("scope")).toBe("col");
    checkbox(root, "Select Fix the gate").click();
    await settle();
    expect(status.textContent?.trim()).toBe("1 row selected");
    expect(all.indeterminate).toBe(true);
    expect(all.checked).toBe(false);
    expect(find(root, "tbody tr:nth-child(3)").classList.contains("crom-table__row--selected")).toBe(true);
    all.click();
    await settle();
    expect(status.textContent?.trim()).toBe("4 rows selected");
    expect(all.checked).toBe(true);
    expect(all.indeterminate).toBe(false);
    all.click();
    await settle();
    expect(status.textContent?.trim()).toBe("No rows selected");
    expect(changes.map((ids) => ids.length)).toEqual([1, 4, 0]);
    expect(changes[0]).toEqual(["t2"]);
  });

  it("marks a document in conflict with an icon and the words In conflict", async () => {
    const server = tasksServer();
    server.conflicts.set("t1", { version: "c1", versionIds: ["t1", "t1b"] });
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, label: "Tasks" }), { server });
    const marker = find(root, "tbody tr:nth-child(2) .crom-table__conflict");
    expect(marker.textContent?.trim()).toBe("In conflict");
    expect(find(marker, "svg").getAttribute("aria-hidden")).toBe("true");
    expect(root.querySelectorAll(".crom-table__conflict")).toHaveLength(1);
  });

  it("shows a conflict that arrives at the version shown in a cell's form after refresh(), and its end, and access lost or gained", async () => {
    const server = tasksServer();
    const table = ref<{ refresh: () => Promise<void> } | null>(null);
    const { root } = await show(
      () =>
        h(
          CromTable,
          { ref: table, db: "db1", columns: COLUMNS, mode: "all", sortBy: "/title", caption: "Tasks" },
          {
            "cell-size": ({ document }: { document: Doc }) =>
              h(CromForm, { db: "db1", id: document.id, thing: "task", actionBar: false, meta: false }, { default: () => [h(CromCheckbox, { name: "/done", label: `Done: ${String(document.content["title"])}`, saveOnChange: true })] }),
          },
        ),
      { server },
    );
    const refresh = async () => {
      await table.value?.refresh();
      await settle();
    };
    const rowOf = (title: string) => [...root.querySelectorAll("tbody tr")].find((row) => row.querySelector("th")?.textContent?.includes(title)) as HTMLElement;
    const banner = () => rowOf("Fix the gate").querySelector(".crom-banner__title")?.textContent ?? null;
    expect(banner()).toBeNull();

    server.conflicts.set("t2", { version: "c1", versionIds: ["t2", "t2b"] });
    await refresh();
    expect(server.document("db1", "t2")?.version).toBe("v1");
    expect(banner()).toBe("This task is in conflict");
    expect(rowOf("Fix the gate").querySelector(".crom-table__conflict")).not.toBeNull();

    server.conflicts.delete("t2");
    await refresh();
    expect(banner()).toBeNull();
    expect(rowOf("Fix the gate").querySelector(".crom-table__conflict")).toBeNull();

    const gate = server.document("db1", "t2") as FakeDocument;
    gate.access = { read: true, update: false, delete: false };
    await refresh();
    expect(rowOf("Fix the gate").querySelector("input[type=checkbox]")).toBeNull();
    gate.access = { read: true, update: true, delete: true };
    await refresh();
    expect(control<HTMLInputElement>(root, "Done: Fix the gate").disabled).toBe(false);
    // The only read: the conflict's versions, once, for who made them.
    expect(server.requests.filter((request) => request.method === "GET" && request.path.includes("/documents/")).map((request) => request.path)).toEqual(["/api/v0/databases/db1/documents/t2/conflict"]);
  });

  it("says quietly, under the rows, when a refresh fails, and stops when one works", async () => {
    const server = tasksServer();
    const table = ref<{ refresh: () => Promise<void> } | null>(null);
    const { root } = await show(() => h(CromTable, { ref: table, db: "db1", columns: COLUMNS, label: "Tasks" }), { server });
    const line = find(root, ".crom-table__check-failed");
    expect(line.getAttribute("role")).toBe("status");
    expect(line.textContent).toBe("");
    server.down = true;
    await table.value?.refresh();
    await settle();
    expect(line.textContent).toMatch(/^Couldn't check for changes\. Last checked at \d{1,2}:\d{2}\s[AP]M\.$/);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(4);
    server.down = false;
    await table.value?.refresh();
    await settle();
    expect(line.textContent).toBe("");
  });

  it("says when there is nothing, across every column", async () => {
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, selectable: true, label: "Tasks" }));
    const cell = find(root, "tbody td");
    expect(cell.getAttribute("colspan")).toBe("4");
    expect(cell.textContent?.trim()).toBe("There's nothing here yet.");
    expect(checkbox(root, "Select all 0 rows").disabled).toBe(true);
  });

  it("says the server can't be reached, without the browser's words", async () => {
    const server = new FakeServer();
    server.down = true;
    const { root } = await show(() => h(CromTable, { db: "db1", columns: COLUMNS, label: "Tasks" }), { server });
    const alert = find(root, "[role=alert]");
    expect(alert.textContent).toContain("The server can't be reached. Check the connection and try again.");
    expect(alert.textContent).not.toContain("Failed to fetch");
  });

  it("sorts a row again by the version a form in its cells loaded, with no read, and the focus moves with it", async () => {
    const server = tasksServer();
    const { root } = await show(
      () =>
        h(
          CromTable,
          { db: "db1", columns: COLUMNS, mode: "all", sortBy: "/title", caption: "Tasks" },
          {
            "cell-size": ({ document }: { document: Doc }) =>
              h(CromForm, { db: "db1", id: document.id, thing: "task", actionBar: false, meta: false }, { default: () => [h(CromCheckbox, { name: "/done", label: `Done: ${String(document.content["title"])}`, saveOnChange: true })] }),
          },
        ),
      { server },
    );
    const titles = () => bodyRows(root).map((row) => row[0]);
    expect(titles()).toEqual(["Buy paint", "Clean the gutters", "Fix the gate", "Paint the porch"]);
    // Someone renamed it; the tick here is refused and the row loads theirs.
    const buy = server.document("db1", "t3") as FakeDocument;
    server.saveDocument(buy, { ...buy.content, title: "Wash the car" });
    control<HTMLInputElement>(root, "Done: Buy paint").focus();
    control(root, "Done: Buy paint").click();
    await settle();
    expect(titles()).toEqual(["Clean the gutters", "Fix the gate", "Paint the porch", "Wash the car"]);
    // The focus moved with the row.
    expect(document.activeElement).toBe(control(root, "Done: Wash the car"));
    expect(server.to("/api/v0/databases/db1/find")).toHaveLength(1);
  });
});
