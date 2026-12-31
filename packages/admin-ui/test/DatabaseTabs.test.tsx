import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { fakeFetch, type Answer, type Sent } from "./fake-server.ts";
import { Routed } from "./routed.tsx";

const ADA = { personId: "p-ada", displayName: "Ada Admin", email: "ada@example.com", serverAdmin: true, serverName: "office-1" };
const full = { visible: true, read: true, write: true, create: true, admin: true };
const readOnly = { visible: true, read: true, write: false, create: false, admin: false };
const DB = { databaseId: "d-1", name: "Sales tickets", createdAt: "2026-11-12T10:00:00Z", createdBy: "p-ada", access: full, state: "ok", syncPending: false, otherHolders: [], newReplica: null, oldFile: null, home: { serverId: "s-1", name: "office-1", publicUrl: "https://office-1.example.org", here: true, state: "home", kind: "start", generation: 1, removed: false, waitingFor: [] } };
const BASE = "/api/v0/databases/d-1";
const ACL = {
  admins: ["p-ada", "cromdb-server"],
  creators: ["p-ada", "p-bob"],
  writers: ["p-ada", "p-bob", "p-carol"],
  readers: ["p-ada", "p-bob"],
  noAccess: [],
  version: "acl-v1",
  createdAt: "2026-11-12T10:00:00Z",
  createdBy: "p-ada",
  updatedAt: "2026-11-12T10:00:00Z",
  updatedBy: "p-ada",
};
const SETTINGS = { databaseId: "d-1", name: "Sales tickets", purgeAfterDays: 30, level: 4 };
const CARDS = { people: [{ personId: "p-bob", displayName: "Bob Baker" }, { personId: "p-carol", displayName: "Carol Carter" }, { personId: "p-ada", displayName: "Ada Admin" }] };

function start(path: string, routes: Record<string, Answer | ((sent: Sent) => Answer)>, database = DB) {
  const server = fakeFetch({
    "GET /api/v0/me": { body: ADA },
    "GET /api/v0/people/cards": { body: CARDS },
    [`GET ${BASE}`]: { body: database },
    [`POST ${BASE}/find`]: { body: { documents: [], next: null } },
    [`GET ${BASE}/acl`]: { body: ACL, headers: { etag: '"acl-v1"' } },
    [`GET ${BASE}/settings`]: { body: SETTINGS, headers: { etag: '"settings-v1"' } },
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

const box = (name: RegExp | string) => screen.getByRole("checkbox", { name });
const puts = (sent: readonly Sent[], suffix: string) => sent.filter((s) => s.method === "PUT" && s.url.endsWith(suffix));

afterEach(() => window.localStorage.clear());

describe("the Access tab", () => {
  it("shows the lists as a grid, with the server locked and the warnings in each row", async () => {
    start("/databases/d-1/access", {});
    const table = await screen.findByRole("table", { name: /who may do what/i });
    // The names come from a second request, after the table shows.
    await within(table).findByText("Bob Baker");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual(["The servercromdb-server · locked", "Ada Admin (you)", "Bob Baker", "Carol Carter"]);
    expect(box("Admin: The server")).toHaveProperty("checked", true);
    expect(box("Admin: The server")).toHaveProperty("disabled", true);
    expect(within(rows[3] as HTMLElement).getByText("Writer without reader: can't edit anything")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("You can't lock yourself out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save access" })).toHaveProperty("disabled", true);
  });

  it("saves every list at once, with the version read", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/access", {
      [`PUT ${BASE}/acl`]: (sent) => ({ body: { ...ACL, ...(sent.body as object), version: "acl-v2" }, headers: { etag: '"acl-v2"' } }),
    });
    await user.click(await screen.findByRole("checkbox", { name: "Reader: Carol Carter" }));
    expect(screen.queryByText("Writer without reader: can't edit anything")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save access" }));
    await screen.findByText(/^Saved\./);
    const [put] = puts(server.sent, "/acl");
    expect(put?.headers["if-match"]).toBe('"acl-v1"');
    expect(put?.body).toEqual({ ...pickLists(ACL), readers: ["p-ada", "p-bob", "p-carol"] });
  });

  it("adds a person by ID as a reader, and refuses anonymous", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/access", { [`PUT ${BASE}/acl`]: (sent) => ({ body: { ...ACL, ...(sent.body as object) }, headers: { etag: '"acl-v2"' } }) });
    const add = await screen.findByLabelText(/^Add person/);
    await user.type(add, "anonymous{Enter}");
    expect(screen.getByText(/no anonymous sessions/)).toBeTruthy();
    await user.clear(add);
    await user.type(add, "p-dana{Enter}");
    expect(box(/^Reader: p-dana/)).toHaveProperty("checked", true);
    await user.click(screen.getByRole("button", { name: "Save access" }));
    await screen.findByText(/^Saved\./);
    expect(puts(server.sent, "/acl")[0]?.body).toMatchObject({ readers: ["p-ada", "p-bob", "p-dana"] });
  });

  it("won't save a grid that takes away your own admin", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/access", {});
    await user.click(await screen.findByRole("checkbox", { name: "Admin: Ada Admin (you)" }));
    expect((screen.getByRole("alert")).textContent).toMatch(/can't remove yourself from the admins/);
    expect(screen.getByRole("button", { name: "Save access" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(box("Admin: Ada Admin (you)")).toHaveProperty("checked", true);
    expect(puts(server.sent, "/acl")).toEqual([]);
  });

  it("asks before unsaved changes are left for another tab, and keeps them on Stay", async () => {
    const user = userEvent.setup();
    start("/databases/d-1/access", {});
    await user.click(await screen.findByRole("checkbox", { name: /^Reader: Carol Carter/ }));
    const tabs = screen.getByRole("navigation", { name: "Database" });
    await user.click(within(tabs).getByRole("link", { name: "Settings" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(dialog.textContent).toContain("Your changes to the access lists will be lost.");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Stay" }));
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("heading", { name: "Access" })).toBeTruthy();
    expect(box(/^Reader: Carol Carter/)).toHaveProperty("checked", true);
    await user.click(within(tabs).getByRole("link", { name: "Settings" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave" }));
    expect(await screen.findByRole("heading", { name: "Database settings" })).toBeTruthy();
  });

  it("moves to another tab without asking once the changes are saved", async () => {
    const user = userEvent.setup();
    start("/databases/d-1/access", { [`PUT ${BASE}/acl`]: (sent) => ({ body: { ...ACL, ...(sent.body as object) }, headers: { etag: '"acl-v2"' } }) });
    await user.click(await screen.findByRole("checkbox", { name: /^Reader: Carol Carter/ }));
    await user.click(screen.getByRole("button", { name: "Save access" }));
    await screen.findByText(/^Saved\./);
    await user.click(within(screen.getByRole("navigation", { name: "Database" })).getByRole("link", { name: "Settings" }));
    expect(await screen.findByRole("heading", { name: "Database settings" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("keeps the changes on screen when someone else saved first, until Reload", async () => {
    const user = userEvent.setup();
    let reads = 0;
    start("/databases/d-1/access", {
      [`GET ${BASE}/acl`]: () => {
        reads += 1;
        return reads === 1 ? { body: ACL, headers: { etag: '"acl-v1"' } } : { body: { ...ACL, readers: [...ACL.readers, "p-carol"], version: "acl-v2" }, headers: { etag: '"acl-v2"' } };
      },
      [`PUT ${BASE}/acl`]: { status: 412, body: { error: { code: "STALE_VERSION", message: "stale" } } },
    });
    await user.click(await screen.findByRole("checkbox", { name: "Creator: Carol Carter" }));
    await user.click(screen.getByRole("button", { name: "Save access" }));
    expect(await screen.findByText(/Someone changed the access/)).toBeTruthy();
    expect(box("Creator: Carol Carter")).toHaveProperty("checked", true);
    expect(box("Creator: Carol Carter")).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(box("Reader: Carol Carter")).toHaveProperty("checked", true));
    expect(box("Creator: Carol Carter")).toHaveProperty("checked", false);
    expect(screen.queryByText(/Someone changed the access/)).toBeNull();
  });

  it("filters the rows by name", async () => {
    const user = userEvent.setup();
    start("/databases/d-1/access", {});
    await screen.findByRole("table", { name: /who may do what/i });
    await user.type(screen.getByRole("searchbox", { name: "Filter the names" }), "car");
    const table = screen.getByRole("table", { name: /who may do what/i });
    expect(within(table).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual(["Carol Carter"]);
  });

  it("isn't offered to someone who doesn't admin the database", async () => {
    start("/databases/d-1/documents", {}, { ...DB, access: readOnly });
    await screen.findByRole("link", { name: "Replicas" });
    expect(screen.queryByRole("link", { name: "Access" })).toBeNull();
  });
});

function pickLists(acl: typeof ACL) {
  const { admins, creators, writers, readers, noAccess } = acl;
  return { admins, creators, writers, readers, noAccess };
}

describe("the Replicas tab", () => {
  it("lists every replica, this one marked, and whether this replica has anything from each other one", async () => {
    start("/databases/d-1/replicas", {
      [`GET ${BASE}/replicas`]: {
        body: {
          replicas: [
            { instanceId: "i-office", name: "office-1", createdAt: "2026-11-12T10:00:00Z", thisReplica: true, status: "active" },
            { instanceId: "i-warehouse", name: "warehouse", createdAt: "2026-11-13T10:00:00Z", thisReplica: false, knownThrough: 12, status: "active" },
            { instanceId: "i-0123456789abcdef", createdAt: "2026-11-14T10:00:00Z", thisReplica: false, knownThrough: 0, status: "retired" },
          ],
          stale: false,
          purgedThrough: 0,
        },
      },
    });
    const table = await screen.findByRole("table", { name: "The replicas" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0]?.textContent)).toEqual(["Active", "Active", "Retired"]);
    expect(rows.map((row) => within(row).getAllByRole("cell")[1]?.textContent)).toEqual(["n/a", "Yes", "Not yet"]);
    expect((within(rows[0] as HTMLElement).getByRole("rowheader")).textContent).toMatch("office-1 (this replica)");
    // Retire for every replica but this one and one already retired.
    expect(rows.map((row) => within(row).queryByRole("button")?.textContent ?? null)).toEqual([null, "Retire…", null]);
    expect((within(rows[2] as HTMLElement).getByRole("rowheader")).textContent).toMatch("i-012345…");
    expect(screen.getByText(/Its access lists and name are changed there\./).parentElement?.textContent).toMatch(/^Home: office-1 \(this server\)/);
  });

  it("says when this replica is stale, and which replica found it", async () => {
    start("/databases/d-1/replicas", {
      [`GET ${BASE}/replicas`]: {
        body: {
          replicas: [
            { instanceId: "i-office", name: "office-1", createdAt: "2026-11-12T10:00:00Z", thisReplica: true },
            { instanceId: "i-east", name: "branch-east", createdAt: "2026-08-02T10:00:00Z", thisReplica: false, knownThrough: 3 },
          ],
          stale: true,
          staleSource: "i-east",
          purgedThrough: 0,
        },
      },
    });
    expect((await screen.findByText(/This server's replica is stale/)).textContent).toMatch("when it synced with branch-east");
    expect(screen.getByText("Stale: needs a resync")).toBeTruthy();
  });
});

describe("the Settings tab", () => {
  it("saves a new name and purge days with the version read, and the page shows the new name", async () => {
    const user = userEvent.setup();
    const server = start("/databases/d-1/settings", {
      [`PUT ${BASE}/settings`]: (sent) => ({ body: { ...SETTINGS, ...(sent.body as object) }, headers: { etag: '"settings-v2"' } }),
    });
    const name = await screen.findByLabelText("Name");
    await user.clear(name);
    await user.type(name, " Tickets ");
    const days = screen.getByLabelText("Purge deletions after (days)");
    await user.clear(days);
    await user.type(days, "45");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved.");
    const [put] = puts(server.sent, "/settings");
    expect(put?.headers["if-match"]).toBe('"settings-v1"');
    expect(put?.body).toEqual({ name: "Tickets", purgeAfterDays: 45 });
    expect((screen.getByRole("heading", { level: 1 })).textContent).toMatch("Tickets");
  });

  it("refuses a blank name and purge days outside 1 to 3650", async () => {
    const user = userEvent.setup();
    start("/databases/d-1/settings", {});
    const days = await screen.findByLabelText("Purge deletions after (days)");
    for (const text of ["0", "3651", "1.5", "ten"]) {
      await user.clear(days);
      await user.type(days, text);
      expect(screen.getByText(/whole number of days, from 1 to 3650/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
    }
    await user.clear(days);
    await user.type(days, "3650");
    await user.clear(screen.getByLabelText("Name"));
    expect(screen.getByText("Give the database a name.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  });

  it("shows the level and the ID, and is read-only to someone who doesn't admin the database", async () => {
    start("/databases/d-1/settings", {}, { ...DB, access: readOnly });
    expect(await screen.findByText("Only the database's admins can change these.")).toBeTruthy();
    expect(screen.getByLabelText("Name")).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("d-1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  });

  it("says when someone else saved first", async () => {
    const user = userEvent.setup();
    start("/databases/d-1/settings", { [`PUT ${BASE}/settings`]: { status: 412, body: { error: { code: "STALE_VERSION", message: "stale" } } } });
    const days = await screen.findByLabelText("Purge deletions after (days)");
    await user.clear(days);
    await user.type(days, "60");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/Someone changed these settings/)).toBeTruthy();
    expect(days).toHaveProperty("value", "60");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);
  });
});

describe("the databases list's counts", () => {
  it("shows each database's replicas and conflicts once counted, conflicts linked to them, a capped count as 1000+", async () => {
    start("/databases", {
      "GET /api/v0/databases": {
        body: {
          databases: [DB, { ...DB, databaseId: "d-2", name: "Big" }],
          unavailable: [],
        },
      },
      [`GET ${BASE}/summary`]: { body: { replicas: 3, conflicts: 2, conflictsCapped: false } },
      "GET /api/v0/databases/d-2/summary": { body: { replicas: 1, conflicts: 1000, conflictsCapped: true } },
    });
    const link = await screen.findByRole("link", { name: "2 documents in conflict: show them" });
    expect(link.getAttribute("href")).toBe("/databases/d-1/documents?conflict=1");
    expect(await screen.findByRole("link", { name: "1000+ documents in conflict: show them" })).toBeTruthy();
    const row = screen.getByRole("link", { name: "Sales tickets" }).closest("tr") as HTMLElement;
    expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toContain("3");
  });
});

describe("a database other servers hold", () => {
  const OTHERS = [{ serverId: "s-2", name: "office-2" }];

  it("says changes wait for a sync, disables them, and lets a server admin take them now", async () => {
    let pending = true;
    const server = start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": () => ({ body: { ...DB, otherHolders: OTHERS, syncPending: pending } }),
      "POST /api/v0/server/writes/take": () => {
        pending = false;
        return { body: { released: [{ databaseId: "d-1", name: "Sales tickets", directory: false, holders: ["s-2"] }] } };
      },
    });
    const banner = (await screen.findByText("Waiting for a sync.")).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain("Changes wait until it has synced");
    expect(banner.textContent).toContain("Reading works.");
    // No New document while changes wait, and the empty list doesn't point to it.
    expect(await screen.findByText("There are no documents you can read yet.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New document" })).toBeNull();
    const user = userEvent.setup();
    await user.click(within(banner).getByRole("button", { name: "Take changes now…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Take changes now, before a sync?" });
    await user.click(within(dialog).getByRole("button", { name: "Take changes now" }));
    await waitFor(() => expect(screen.queryByText("Waiting for a sync.")).toBeNull());
    expect(await screen.findByRole("link", { name: "New document" })).toBeTruthy();
    expect(server.sent.find((s) => s.url.endsWith("/writes/take"))?.body).toEqual({ databaseId: "d-1" });
  });

  const OLD = { noticedAt: "2026-12-30T14:02:00.000Z", found: "data", fileChangeAt: "2026-12-28T09:15:00.000Z", lastKnownAt: "2026-12-30T13:58:00.000Z", newReplicaAt: null, replaced: null };

  it("says an old file was put back in a few words, and one button brings it up to date", async () => {
    let oldFile: Record<string, unknown> | null = OLD;
    const server = start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": () => ({ body: { ...DB, otherHolders: OTHERS, oldFile } }),
      "POST /api/v0/server/databases/d-1/new-replica": () => {
        oldFile = null;
        return { body: { from: "s-2", fromName: "office-2", delivery: "now", joined: true, replaced: null } };
      },
    });
    const banner = (await screen.findByText("An old file of this database was put back.")).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain("People can go on reading and saving here. Nothing syncs with office-2 until this is brought up to date.");
    expect(within(banner).getAllByRole("button").map((button) => button.textContent)).toEqual(["Bring it up to date"]);
    // Nothing is refused: the documents can be changed.
    expect(await screen.findByRole("link", { name: "New document" })).toBeTruthy();
    await userEvent.setup().click(within(banner).getByRole("button", { name: "Bring it up to date" }));
    expect((await screen.findByText("It is up to date.")).closest(".banner")?.textContent).toContain("What people saved here has gone to office-2");
    expect(screen.queryByText("An old file of this database was put back.")).toBeNull();
    expect(server.sent.filter((s) => s.url.endsWith("/new-replica"))).toHaveLength(1);
  });

  it("points to Backups when the old file couldn't join, and ends when the admin says so", async () => {
    let oldFile: Record<string, unknown> | null = OLD;
    start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": () => ({ body: { ...DB, otherHolders: OTHERS, oldFile } }),
      "POST /api/v0/server/databases/d-1/new-replica": () => {
        oldFile = { ...OLD, newReplicaAt: "2026-12-30T14:20:00.000Z", replaced: "x.cromdb.2026-12-30T14-20-00Z" };
        return { body: { from: "s-2", fromName: "office-2", delivery: "now", joined: false, replaced: "databases/replaced/x.cromdb.2026-12-30T14-20-00Z" } };
      },
      "POST /api/v0/databases/d-1/old-file/done": () => {
        oldFile = null;
        return { status: 204 };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Bring it up to date" }));
    expect((await screen.findByText("One step left after an old file was put back.")).closest(".banner")?.textContent).toContain("recover it on the Backups tab");
    await user.click(screen.getByRole("button", { name: "Done with the old file" }));
    await waitFor(() => expect(screen.queryByText("One step left after an old file was put back.")).toBeNull());
    expect(screen.queryByText("It is up to date.")).toBeNull();
  });

  it("says why the old file wasn't brought up to date, keeps the button, and says when it waits for the other server's sync", async () => {
    let newReplica: Record<string, unknown> | null = null;
    let refuse = true;
    start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": () => ({ body: { ...DB, otherHolders: OTHERS, oldFile: OLD, newReplica } }),
      "POST /api/v0/server/databases/d-1/new-replica": () => {
        if (refuse) return { status: 503, body: { error: { code: "PEER_UNREACHABLE", message: "office-2 can't be reached" } } };
        newReplica = { from: "s-2", fromName: "office-2", requestedAt: "2026-12-30T14:20:00.000Z" };
        return { body: { from: "s-2", fromName: "office-2", delivery: "waiting", joined: false, replaced: null } };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Bring it up to date" }));
    expect((await screen.findByRole("alert")).textContent).toContain("office-2 can't be reached");
    refuse = false;
    await user.click(screen.getByRole("button", { name: "Bring it up to date" }));
    expect((await screen.findByText("The old file of this database is being brought up to date.")).closest(".banner")?.textContent).toContain("There is nothing more to do");
    expect(screen.queryByRole("button", { name: "Bring it up to date" })).toBeNull();
  });

  const LISTS = { admins: ["p-ada"], creators: [], writers: [], readers: ["*"], noAccess: [] };
  const ACL = { ...LISTS, version: "v-1", createdAt: "2026-11-12T10:00:00Z", createdBy: "p-ada", updatedAt: "2026-11-12T10:00:00Z", updatedBy: "p-ada" };

  it("shows the access lists the old file had where they differ, until an admin has seen them", async () => {
    let differences: unknown[] = [{ why: "joined", from: "i-1", at: "2026-12-30T14:20:00.000Z", lists: { ...LISTS, readers: [], writers: ["*"] } }];
    start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1/acl": { headers: { etag: '"v-1"' }, body: ACL },
      "GET /api/v0/databases/d-1/access-differences": () => ({ body: { differences } }),
      "POST /api/v0/databases/d-1/access-differences/dismiss": () => {
        differences = [];
        return { status: 204 };
      },
    });
    const banner = (await screen.findByText("The old file put back here had other access lists.")).closest(".banner") as HTMLElement;
    expect(within(banner).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Writer: only in the old file, everyone who logs in", "Reader: only now, everyone who logs in"]);
    await userEvent.setup().click(within(banner).getByRole("button", { name: "Don't show this again" }));
    await waitFor(() => expect(screen.queryByText("The old file put back here had other access lists.")).toBeNull());
  });

  it("warns that another server has other access lists, and settles it by saving the ones here again", async () => {
    let differences: unknown[] = [{ why: "synced", from: "i-1", fromName: "office-2", at: "2026-12-30T14:20:00.000Z", lists: { ...LISTS, readers: [] } }];
    const server = start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1/acl": { headers: { etag: '"v-1"' }, body: ACL },
      "GET /api/v0/databases/d-1/access-differences": () => ({ body: { differences } }),
      "PUT /api/v0/databases/d-1/acl": () => {
        differences = [];
        return { headers: { etag: '"v-2"' }, body: ACL };
      },
    });
    await userEvent.setup().click(await screen.findByRole("button", { name: "Keep this server's lists" }));
    await waitFor(() => expect(screen.queryByText(/office-2 has other access lists than this server/)).toBeNull());
    expect(server.sent.find((s) => s.method === "PUT")?.body).toEqual(LISTS);
  });

  it("says that documents have two versions a sync can't choose between", async () => {
    start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1/backups": { body: { backups: [], replaced: [], suspects: 3, suspectsCapped: false, sameClock: 2 } },
    });
    expect((await screen.findByText("2 documents have two versions that a sync can't choose between.")).closest(".banner")?.textContent).toContain("Choose one on the Backups tab");
  });

  it("on a server alone, says everything works after an old file was put back, and ends the notice", async () => {
    let oldFile: Record<string, unknown> | null = { ...OLD, fileChangeAt: null };
    const server = start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": () => ({ body: { ...DB, oldFile } }),
      "POST /api/v0/databases/d-1/old-file/done": () => {
        oldFile = null;
        return { status: 204 };
      },
    });
    const banner = (await screen.findByText("An old file of this database was put back.")).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain("It has no changes in it");
    expect(banner.textContent).toContain("Everything works.");
    await userEvent.setup().click(within(banner).getByRole("button", { name: "Done with the old file" }));
    await waitFor(() => expect(screen.queryByText("An old file of this database was put back.")).toBeNull());
    expect(server.sent.filter((s) => s.url.endsWith("/old-file/done"))).toHaveLength(1);
  });

  it("offers a stale replica a new replica from the server that holds it, and says to recover", async () => {
    const server = start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": { body: { ...DB, state: "stale", otherHolders: OTHERS } },
      "POST /api/v0/server/databases/d-1/new-replica": { body: { from: "s-2", fromName: "office-2", delivery: "now", replaced: "databases/replaced/x.cromdb.2026-12-01T10-00-00Z" } },
    });
    const banner = (await screen.findByText("This replica is stale.")).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain("Get a new replica from another server that holds it");
    const user = userEvent.setup();
    await user.click(within(banner).getByRole("button", { name: "Get a new replica from office-2…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Get a new replica from office-2?" });
    expect(dialog.textContent).toContain("If this replica can join office-2 again, it does, and keeps all it holds.");
    await user.click(within(dialog).getByRole("button", { name: "Get a new replica" }));
    expect(
      await screen.findByText("A new replica from office-2 is in place. The old file is kept for 30 days: recover from it on the Backups tab to bring forward what only it had."),
    ).toBeTruthy();
    expect(server.sent.filter((s) => s.url.endsWith("/new-replica")).map((s) => s.method)).toEqual(["POST"]);
  });

  it("says a new replica is on its way, and offers no other", async () => {
    start("/databases/d-1/documents", {
      "GET /api/v0/databases/d-1": { body: { ...DB, state: "rewound", otherHolders: OTHERS, newReplica: { from: "s-2", fromName: "office-2", requestedAt: "2026-12-01T10:00:00Z" } } },
    });
    expect((await screen.findByText("A new replica is on its way.")).closest(".banner")?.textContent).toMatch(/It was asked of office-2 .+, and comes in that server's next sync with this one\./);
    expect(screen.getByText("This replica went back.").closest(".banner")?.textContent).toContain("Other servers hold this database: to go on with it here, get a new replica from one of them");
    expect(screen.queryByRole("button", { name: /^Get a new replica/ })).toBeNull();
  });

  it("doesn't offer to make a backup live while other servers hold it", async () => {
    start("/databases/d-1/documents", { "GET /api/v0/databases/d-1": { body: { ...DB, state: "backup", otherHolders: OTHERS } } });
    const banner = (await screen.findByText("This replica is a backup.")).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain("making it the live replica isn't safe: get a new replica from one of them instead");
    expect(within(banner).queryByRole("button", { name: /live replica/ })).toBeNull();
    expect(within(banner).getByRole("button", { name: "Get a new replica from office-2…" })).toBeTruthy();
  });
});

describe("a database whose home is another server", () => {
  const AWAY = { serverId: "s-2", name: "office-2", publicUrl: "https://office-2.example.org", here: false, state: "elsewhere", kind: "start", generation: 1, removed: false, waitingFor: [] };

  it("keeps the access lists and the name read-only here, saying where they change", async () => {
    start("/databases/d-1/settings", { "GET /api/v0/databases/d-1": { body: { ...DB, home: AWAY } } });
    const name = await screen.findByRole("textbox", { name: "Name" });
    expect(name).toHaveProperty("readOnly", true);
    expect(screen.getByText("Changed only on the home server, office-2.")).toBeTruthy();
  });

  it("shows the Access tab read-only: where to change it first, nothing to tick, add, save or discard", async () => {
    start("/databases/d-1/access", { "GET /api/v0/databases/d-1": { body: { ...DB, home: AWAY } } });
    const table = await screen.findByRole("table", { name: /who may do what/i });
    await within(table).findByText("Bob Baker");
    const note = screen.getByText(/^Access lists are changed only on the database's home server/);
    expect(note.textContent).toBe("Access lists are changed only on the database's home server: change them on office-2.");
    expect(within(note).getByRole("link", { name: "office-2" }).getAttribute("href")).toBe("https://office-2.example.org");
    // At the top: before the grid.
    expect(note.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const boxes = within(table).getAllByRole("checkbox");
    expect(boxes.length).toBeGreaterThan(0);
    expect(boxes.every((item) => (item as HTMLInputElement).disabled)).toBe(true);
    for (const name of ["Save access", "Discard changes", "Add"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText(/^Add person:/)).toBeNull();
  });

  it("offers neither Remove for the home's server nor Retire for a replica another server holds", async () => {
    const server = (serverId: string, name: string, self: boolean) => ({ serverId, name, publicUrl: `https://${name}.example.org`, fingerprint: "f", version: "0.5.0", versionDiffers: false, joinedAt: "2026-11-12T10:00:00Z", approvedBy: "p-ada", removed: null, self, directoryHome: self, links: [] });
    start("/databases/d-1/replicas", {
      "GET /api/v0/databases/d-1": { body: { ...DB, home: AWAY } },
      [`GET ${BASE}/replicas`]: {
        body: {
          replicas: [
            { instanceId: "i-1", name: "office-1", createdAt: "2026-11-12T10:00:00Z", thisReplica: true, status: "active", heldBy: { serverId: "s-1", name: "office-1" } },
            { instanceId: "i-2", name: "office-2", createdAt: "2026-11-12T10:00:00Z", thisReplica: false, knownThrough: 4, status: "active", heldBy: { serverId: "s-2", name: "office-2" } },
            { instanceId: "i-3", name: "laptop", createdAt: "2026-11-13T10:00:00Z", thisReplica: false, knownThrough: 0, status: "active" },
            { instanceId: "i-4", name: "office-3", createdAt: "2026-11-14T10:00:00Z", thisReplica: false, knownThrough: 0, status: "active", heldBy: { serverId: "s-3", name: "office-3" } },
          ],
          stale: false,
          purgedThrough: 0,
        },
      },
      "GET /api/v0/server/databases": {
        body: { databases: [{ databaseId: "d-1", name: "Sales tickets", createdAt: "2026-11-12T10:00:00Z", createdBy: "p-ada", here: true, home: { ...AWAY }, holders: [{ serverId: "s-1", name: "office-1", publicUrl: "https://office-1.example.org", instanceId: "i-1" }, { serverId: "s-2", name: "office-2", publicUrl: "https://office-2.example.org", instanceId: "i-2" }] }] },
      },
      "GET /api/v0/server/servers": { body: { servers: [server("s-1", "office-1", true), server("s-2", "office-2", false)], joinRequests: [], syncIntervalSeconds: 60, writesHeld: [] } },
    });
    expect(await screen.findByText("The home: to remove it from office-2, move the home to another server first.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Remove from/ })).toBeNull();
    const table = screen.getByRole("table", { name: "The replicas" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).queryByRole("button")?.textContent ?? null)).toEqual([null, null, "Retire…", null]);
    expect(rows[3]?.textContent).toMatch("office-3's replica: remove the database from that server above");
    expect(rows[1]?.textContent).toMatch("office-2's replica, the home's");
  });

  it("is frozen when its home server was removed, and offers server admins to make this the home", async () => {
    start("/databases/d-1/documents", { "GET /api/v0/databases/d-1": { body: { ...DB, home: { ...AWAY, removed: true } } } });
    expect((await screen.findByText(/^The home server office-2 was removed\./)).textContent).toBe(
      "The home server office-2 was removed. Changes to access lists and the name are frozen until another server becomes the home.",
    );
    expect(screen.getByRole("button", { name: "Make this the home" })).toBeTruthy();
  });
});
