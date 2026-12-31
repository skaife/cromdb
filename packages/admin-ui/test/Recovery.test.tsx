import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { recoveredText } from "../src/screens/backups/DatabaseBackupsScreen.tsx";
import { fakeFetch, type Answer, type Sent } from "./fake-server.ts";
import { Routed } from "./routed.tsx";

const ADA = { personId: "p-ada", displayName: "Ada Admin", email: "ada@example.com", serverAdmin: true, serverName: "office-1" };
const full = { visible: true, read: true, write: true, create: true, admin: true };
const DB = { databaseId: "d-1", name: "Sales tickets", createdAt: "2026-11-12T10:00:00Z", createdBy: "p-ada", access: full, state: "ok", syncPending: false, otherHolders: [], newReplica: null, oldFile: null, home: { serverId: "s-1", name: "office-1", publicUrl: "https://office-1.example.org", here: true, state: "home", kind: "start", generation: 1, removed: false, waitingFor: [] } };
const BASE = "/api/v0/databases/d-1";
const CARDS = { people: [{ personId: "p-ada", displayName: "Ada Admin" }] };

const doc = (id: string, content: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id,
  parentId: null,
  version: `${id}-v`,
  deleted: false,
  content,
  fieldTypes: {},
  readers: [],
  writers: [],
  createdAt: "2026-11-12T10:00:00Z",
  createdBy: "p-ada",
  updatedAt: "2026-11-20T10:00:00Z",
  updatedBy: "p-ada",
  updatedOn: "i-old",
  inConflict: false,
  access: { read: true, update: true, delete: true },
  ...extra,
});

const BACKUPS = {
  backups: [
    { set: "2026-11-27T03-00-00Z", finishedAt: "2026-11-27T03-00-05Z", bytes: 81_920, instanceId: "i-old", ofThisReplica: false },
    { set: "2026-11-28T03-00-00Z", finishedAt: "2026-11-28T03-00-05Z", bytes: 90_112, instanceId: "i-new", ofThisReplica: true },
  ],
  replaced: [{ name: "f.cromdb.2026-11-28T09-00-00Z", keptAt: "2026-11-28T09:00:00.000Z", bytes: 98_304 }],
  suspects: 2,
  suspectsCapped: false,
  sameClock: 0,
};

const SUSPECTS = {
  suspects: [
    {
      key: "doc-1|k/1",
      documentId: "doc-1",
      reason: "concurrent",
      from: "i-old",
      recoveredAt: "2026-11-28T09:05:00Z",
      document: doc("doc-1", { title: "Printer jams", status: "closed" }),
      current: "doc-1-now",
      currentDocument: doc("doc-1", { title: "Printer jams", status: "open" }, { version: "doc-1-now" }),
    },
    { key: "doc-2|k2", documentId: "doc-2", reason: "absent", from: "i-old", recoveredAt: "2026-11-28T09:05:00Z", document: doc("doc-2", { title: "New desk" }), current: null },
  ],
  next: null,
};

function start(path: string, routes: Record<string, Answer | ((sent: Sent) => Answer)>, database: Record<string, unknown> = DB) {
  const server = fakeFetch({
    "GET /api/v0/me": { body: ADA },
    "GET /api/v0/people/cards": { body: CARDS },
    [`GET ${BASE}`]: { body: database },
    [`POST ${BASE}/find`]: { body: { documents: [], next: null } },
    [`GET ${BASE}/backups`]: { body: BACKUPS },
    [`GET ${BASE}/suspects`]: { body: SUSPECTS },
    ...routes,
  });
  vi.stubGlobal("fetch", server.fetch);
  render(
    <Routed path={path}>
      <App />
    </Routed>,
  );
  return server;
}

const posts = (sent: readonly Sent[], suffix: string) => sent.filter((s) => s.method === "POST" && s.url.split("?")[0]?.endsWith(suffix));

afterEach(() => window.localStorage.clear());

describe("two versions that look the same to a sync", () => {
  const clash = { ...SUSPECTS.suspects[0], key: "doc-1|k/2", sameClock: true, fromName: "office-2" };

  it("names the server that has the other one, and keeps the one here when asked", async () => {
    const server = start("/databases/d-1/backups", {
      [`GET ${BASE}/suspects`]: { body: { suspects: [clash], next: null } },
      [`DELETE ${BASE}/suspects/${encodeURIComponent(clash.key)}`]: { status: 204 },
      [`POST ${BASE}/suspects/${encodeURIComponent(clash.key)}/discard`]: { status: 204 },
    });
    const card = await screen.findByRole("article", { name: "Suspect: document doc-1" });
    expect(card.textContent).toContain("office-2 has another version of this document that looks the same to a sync");
    expect(within(card).getAllByRole("columnheader").map((head) => head.textContent)).toEqual(["Field", "Here now", "On office-2"]);
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Use the other version", "Use it with my edits…", "Keep the one here"]);
    const user = userEvent.setup();
    await user.click(within(card).getByRole("button", { name: "Keep the one here" }));
    await user.click(within(await screen.findByRole("alertdialog", { name: "Keep the version here?" })).getByRole("button", { name: "Keep the one here" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Suspect: document doc-1" })).toBeNull());
    expect(server.sent.filter((s) => s.method !== "GET" && s.url.includes("/suspects/"))).toHaveLength(1);
  });
});

describe("the Backups tab", () => {
  it("is for the database's admins, with the count of suspects waiting", async () => {
    start("/databases/d-1/documents", {});
    const tabs = await screen.findByRole("navigation", { name: "Database" });
    expect(await within(tabs).findByLabelText("2 suspects waiting")).toBeTruthy();
    expect(within(tabs).getAllByRole("link").map((link) => link.textContent)).toEqual(["Documents", "Access", "Replicas", "Backups2", "Settings"]);
  });

  it("lists the backups in the sets and the replaced files, and recovers from one after asking", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/backups", { [`POST ${BASE}/recover`]: { body: { suspects: 3, known: 40, seen: 0 } } });
    const sets = await screen.findByRole("region", { name: "Backups in the backup sets, scrollable" });
    const rows = within(sets).getAllByRole("row").slice(1);
    expect(within(rows[0] as HTMLElement).getByRole("button", { name: "Recover from this backup: 2026-11-27T03-00-00Z" })).toBeTruthy();
    expect(within(rows[1] as HTMLElement).queryByRole("button", { name: /Recover/ })).toBeNull();
    expect(within(rows[1] as HTMLElement).getByText("A backup of this replica: nothing to recover")).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByRole("button", { name: "Restore from 2026-11-27T03-00-00Z" })).toBeTruthy();

    const replaced = screen.getByRole("region", { name: "Files replaced by a restore, scrollable" });
    await user.click(within(replaced).getByRole("button", { name: /^Recover from this file: the file replaced/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Nothing in the database changes until you do");
    await user.click(within(dialog).getByRole("button", { name: "Recover" }));
    expect(await screen.findByText(/Found 3 versions only the file replaced/)).toBeTruthy();
    expect(posts(server.sent, "/recover").map((s) => s.body)).toEqual([{ replaced: "f.cromdb.2026-11-28T09-00-00Z" }]);
  });

  it("restores from a set for server admins, saying the access lists go back too", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/backups", {
      "POST /api/v0/server/backups/2026-11-27T03-00-00Z/restore": {
        body: { databaseId: "d-1", name: "Sales tickets", instanceId: "i-3", retired: "i-old", replaced: "databases/replaced/f.cromdb.x", registered: false },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Restore from 2026-11-27T03-00-00Z" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("its access lists go back to how they were then too: check them after restoring");
    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect(await screen.findByText(/^Restored "Sales tickets" from 2026-11-27T03-00-00Z/)).toBeTruthy();
    expect(posts(server.sent, "/restore").map((s) => s.body)).toEqual([{ databaseId: "d-1" }]);
  });

  it("shows each suspect beside the document as it is now, the rows that differ marked", async () => {
    start("/databases/d-1/backups", {});
    const card = await screen.findByRole("article", { name: "Suspect: document doc-1" });
    expect(within(card).getByText("Changed in both")).toBeTruthy();
    const table = within(card).getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Field", "Here now", "In the old file"]);
    const status = within(table).getByText("status").closest("tr") as HTMLElement;
    expect(status.className).toBe("differs");
    expect(within(status).getAllByRole("cell").map((c) => c.textContent)).toEqual(["open", "closed"]);
    const absent = screen.getByRole("article", { name: "Suspect: document doc-2" });
    expect(within(absent).getByText("Not here")).toBeTruthy();
    expect(within(within(absent).getByRole("table")).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Field", "In the old file"]);
  });

  it("shows who may read or write it when that differs, and only then", async () => {
    const [first] = SUSPECTS.suspects;
    const document = doc("doc-1", { title: "Printer jams" }, { readers: ["*"], writers: ["p-ada"] });
    const currentDocument = doc("doc-1", { title: "Printer jams" }, { readers: ["p-ada"], writers: ["p-ada"], version: "doc-1-now" });
    start("/databases/d-1/backups", { [`GET ${BASE}/suspects`]: { body: { suspects: [{ ...first, document, currentDocument }], next: null } } });
    const card = await screen.findByRole("article", { name: "Suspect: document doc-1" });
    const readers = (await within(card).findByRole("rowheader", { name: /^Readers/ })).closest("tr") as HTMLElement;
    expect(readers.className).toContain("differs");
    await waitFor(() => expect(within(readers).getAllByRole("cell").map((c) => c.textContent)).toEqual(["you", "Everyone with access"]));
    expect(within(card).queryByRole("rowheader", { name: /^Writers/ })).toBeNull();
  });

  it("accepts a suspect with its current as ifVersion, with edits, or discards it", async () => {
    const user = userEvent.setup();
    const key1 = encodeURIComponent("doc-1|k/1");
    const key2 = encodeURIComponent("doc-2|k2");
    const server = start("/databases/d-1/backups", {
      [`POST ${BASE}/suspects/${key1}/accept-content`]: { body: { editedThroughConflict: false } },
      [`POST ${BASE}/suspects/${key2}/accept`]: { body: { editedThroughConflict: false } },
    });
    const card = await screen.findByRole("article", { name: "Suspect: document doc-1" });
    await user.click(within(card).getByRole("button", { name: "Accept with my edits…" }));
    const title = within(card).getAllByRole("textbox").find((box) => (box as HTMLInputElement).value === "Printer jams") as HTMLInputElement;
    await user.clear(title);
    await user.type(title, "Printer jams, fixed");
    await user.click(within(card).getByRole("button", { name: "Accept with these edits" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Suspect: document doc-1" })).toBeNull());
    expect(posts(server.sent, "/accept-content")[0]?.body).toEqual({ ifVersion: "doc-1-now", content: { title: "Printer jams, fixed", status: "closed" }, fieldTypes: {} });

    const absent = screen.getByRole("article", { name: "Suspect: document doc-2" });
    await user.click(within(absent).getByRole("button", { name: "Accept" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("If someone deleted it on purpose, it comes back anyway");
    await user.click(within(dialog).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(screen.queryByRole("article", { name: "Suspect: document doc-2" })).toBeNull());
    // No current: no ifVersion.
    expect(posts(server.sent, "/accept")[0]?.body).toEqual({});
    expect(screen.getByText(/None waiting/)).toBeTruthy();
  });

  it("discards after asking, and reads the list again when the document changed meanwhile", async () => {
    const user = userEvent.setup();
    const key1 = encodeURIComponent("doc-1|k/1");
    const key2 = encodeURIComponent("doc-2|k2");
    const server = start("/databases/d-1/backups", {
      [`POST ${BASE}/suspects/${key2}/discard`]: { status: 204 },
      [`POST ${BASE}/suspects/${key1}/accept`]: { status: 412, body: { error: { code: "STALE_VERSION", message: "changed" } } },
    });
    const absent = await screen.findByRole("article", { name: "Suspect: document doc-2" });
    await user.click(within(absent).getByRole("button", { name: "Discard" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(posts(server.sent, "/discard")).toHaveLength(1));

    const card = screen.getByRole("article", { name: "Suspect: document doc-1" });
    await user.click(within(card).getByRole("button", { name: "Accept" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Accept" }));
    expect(await within(card).findByText(/The document changed, or someone decided this suspect/)).toBeTruthy();
    expect(posts(server.sent, "/accept")[0]?.body).toEqual({ ifVersion: "doc-1-now" });
    expect(server.sent.filter((s) => s.method === "GET" && s.url.includes("/suspects")).length).toBeGreaterThan(1);
  });

  it("says what a recover found", () => {
    expect(recoveredText({ suspects: 0, known: 12, seen: 3 }, "the backup X")).toBe("Nothing new in the backup X: everything in it is already here (15 versions compared).");
    expect(recoveredText({ suspects: 1, known: 0, seen: 0 }, "the backup X")).toBe("Found 1 version only the backup X has. It is listed below as suspects, to accept or discard.");
  });
});

describe("a replica that takes no changes", () => {
  it("is badged in the list", async () => {
    start("/databases", {
      "GET /api/v0/databases": { body: { databases: [{ ...DB, state: "retired" }, { ...DB, databaseId: "d-2", name: "Stuck", state: "stale" }], unavailable: [] } },
    });
    expect(await screen.findByText("Retired: read-only for good")).toBeTruthy();
    expect(screen.getByText("Stale")).toBeTruthy();
  });

  it("has a banner across every tab, and what would change it is disabled", async () => {
    const user = userEvent.setup();
    start(
      "/databases/d-1/documents",
      {
        [`GET ${BASE}/acl`]: {
          body: { admins: ["p-ada", "cromdb-server"], creators: [], writers: [], readers: ["p-ada"], noAccess: [], version: "v", createdAt: "x", createdBy: "p-ada", updatedAt: "x", updatedBy: "p-ada" },
          headers: { etag: '"v"' },
        },
        [`GET ${BASE}/replicas`]: {
          body: {
            replicas: [
              { instanceId: "i-here", createdAt: "2026-11-12T10:00:00Z", thisReplica: true, status: "retired" },
              { instanceId: "i-there", createdAt: "2026-11-13T10:00:00Z", thisReplica: false, status: "active" },
            ],
            stale: false,
            purgedThrough: 0,
          },
        },
      },
      { ...DB, state: "retired" },
    );
    const banner = await screen.findByText(/This replica is retired\./);
    expect(banner.closest(".banner")?.className).toBe("banner danger");
    expect(banner.closest("p")?.textContent).toContain("restore it from a backup (on the Backups tab), then recover from this file");
    expect(screen.queryByRole("link", { name: "New document" })).toBeNull();
    await user.click(screen.getByRole("link", { name: "Replicas" }));
    const retire = await screen.findByRole("button", { name: "Retire i-there" });
    expect(retire).toHaveProperty("disabled", true);
    expect(retire.getAttribute("title")).toBe("This replica is retired: it is read-only for good");
    expect(screen.getByText(/This replica is retired\./)).toBeTruthy();
  });

  it("makes a backup the live replica, for server admins, after asking", async () => {
    const user = userEvent.setup();
    let state = "backup";
    const server = start("/databases/d-1/documents", {
      [`GET ${BASE}`]: () => ({ body: { ...DB, state } }),
      [`POST ${BASE}/adopt`]: () => {
        state = "ok";
        return { body: { instanceId: "i-new", retired: "i-old" } };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Make this the live replica…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Do this only if no other replica of the database is in use");
    await user.click(within(dialog).getByRole("button", { name: "Make it the live replica" }));
    await waitFor(() => expect(screen.queryByText(/This replica is a backup\./)).toBeNull());
    expect(posts(server.sent, "/adopt")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "New document" })).toBeTruthy();
  });
});

describe("retiring a replica", () => {
  it("asks first, warns when it introduced others, then lists it as retired", async () => {
    const user = userEvent.setup();
    let retired = false;
    const server = start("/databases/d-1/replicas", {
      [`GET ${BASE}/replicas`]: () => ({
        body: {
          replicas: [
            { instanceId: "i-here", name: "office-1", createdAt: "2026-11-12T10:00:00Z", thisReplica: true, status: "active" },
            { instanceId: "i-hub", name: "hub", createdAt: "2026-11-13T10:00:00Z", thisReplica: false, status: retired ? "retired" : "active", introducedBy: "i-here" },
            { instanceId: "i-leaf", name: "leaf", createdAt: "2026-11-14T10:00:00Z", thisReplica: false, status: "active", introducedBy: "i-hub" },
          ],
          stale: false,
          purgedThrough: 0,
        },
      }),
      [`POST ${BASE}/replicas/i-hub/retire`]: () => {
        retired = true;
        return { status: 204 };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Retire hub" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Retire hub?" });
    expect(dialog.textContent).toContain("It introduced another replica (leaf)");
    await user.click(within(dialog).getByRole("button", { name: "Retire" }));
    expect(await screen.findByText("Retired hub. This replica refuses its changes from now on.")).toBeTruthy();
    expect(posts(server.sent, "/retire")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retire hub" })).toBeNull());
  });
});

describe("the Settings tab's space", () => {
  it("shows the file's size, the free space in it, and when it was last compacted", async () => {
    start("/databases/d-1/settings", {
      [`GET ${BASE}/settings`]: {
        body: { databaseId: "d-1", name: "Sales tickets", purgeAfterDays: 30, level: 4, space: { totalBytes: 200_000_000, freeBytes: 50_000_000 }, compactedAt: "2026-11-20T03:00:00Z" },
        headers: { etag: '"s"' },
      },
    });
    expect(await screen.findByText("200 MB")).toBeTruthy();
    expect(screen.getByText("50.0 MB")).toBeTruthy();
    expect(screen.getByText(/\(25%\)\. Maintenance compacts the file/)).toBeTruthy();
  });
});
