import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/app/App.tsx";
import { fakeFetch, type Answer, type Sent } from "./fake-server.ts";
import { Routed } from "./routed.tsx";

const ADA = { personId: "p-ada", displayName: "Ada Admin", email: "ada@example.com", serverAdmin: true, serverName: "office-1" };
const SAVED = {
  serverName: "office-1",
  publicUrl: "https://office-1.example.org",
  listen: "0.0.0.0:8443",
  tls: { certFile: "/data/tls/fullchain.pem", keyFile: "/data/tls/privkey.pem" },
  trustProxy: false,
  oidcIssuer: "https://login.example.org/realms/office",
  oidcClientId: "cromdb",
  sessionIdleMinutes: 720,
  sessionMaxDays: 7,
  serverDbPurgeAfterDays: 7,
  maintenanceHour: 3,
  maintenanceTimeZone: null,
  updateCheck: false,
  backupKeep: 7,
  syncIntervalSeconds: 60,
  allowedOrigins: [] as string[],
};
const VIEW = {
  saved: SAVED,
  running: SAVED,
  allowedOriginWarnings: [] as { origin: string; reason: string; message: string }[],
  restartKeys: ["publicUrl", "listen", "tls", "trustProxy", "oidcIssuer", "oidcClientId"],
  clientSecretSet: true,
  clientSecretWaiting: false,
  listenFixed: null,
  certificate: { validUntil: "2027-02-18T12:00:00.000Z" },
  canRestart: false,
  serverTimeZone: "America/Los_Angeles",
  lastMaintenance: { at: "2026-11-20T11:00:00.000Z", ok: true },
};
const STATUS = {
  serverName: "office-1",
  publicUrl: "https://office-1.example.org",
  versions: { server: "0.2.0", driver: "0.2.0", engine: "0.8.0" },
  startedAt: "2026-11-20T08:02:00.000Z",
  databases: { available: 4, unavailable: [{ databaseId: "d-old", name: "Old inventory", reason: "level 2 database; this server opens level 4 only", since: "2026-11-20T08:02:00.000Z" }], oldFiles: [] as unknown[], rewound: [] as unknown[], directoryWentBack: false },
  bookmarks: { dataProblem: null as string | null, inBackups: true, backupsProblem: null as string | null, unchecked: [] as unknown[] },
  maintenance: {
    lastRunAt: "2026-11-20T11:00:00.000Z",
    nextDueAt: "2026-11-21T11:00:00.000Z",
    hour: 3,
    zone: "America/Los_Angeles",
    databases: [
      { databaseId: "s", what: "the server database", at: "2026-11-20T11:00:01.000Z", ok: true, tombstones: 12, entries: 0 },
      { databaseId: "d-1", what: 'database "Sales tickets"', at: "2026-11-20T11:00:02.000Z", ok: false, error: "disk full" },
    ],
  },
  update: { state: "off", checkedAt: null, latest: null, changesUrl: null },
  backups: {
    enabled: true,
    last: { at: "2026-11-20T11:00:00.000Z", ok: true, trigger: "scheduled", name: "2026-11-20T10-59-58Z", bytes: 4_200_000, skipped: 0 },
    space: { totalBytes: 50_000_000_000, freeBytes: 12_300_000_000 },
    skippedDatabases: [] as { databaseId: string; name: string; cause: string; state: string | null; reason: string; kept: number; sets: string[] }[],
  },
  dataSpace: { totalBytes: 50_000_000_000, freeBytes: 12_400_000_000 },
};
const SET = {
  name: "2026-11-20T10-59-58Z",
  trigger: "scheduled",
  startedAt: "2026-11-20T10:59:58.000Z",
  finishedAt: "2026-11-20T11:00:00.000Z",
  bytes: 4_200_000,
  databases: 4,
  skipped: [],
};
const BACKUPS = {
  enabled: true,
  folder: "/backups",
  keep: 7,
  running: false,
  current: null,
  last: STATUS.backups.last,
  space: STATUS.backups.space,
  sets: [{ ...SET, name: "2026-11-21T09-00-00Z", trigger: "manual", skipped: [{ databaseId: "d-old", name: "Old inventory", reason: "It is unavailable" }], databases: 3 }, SET],
  skippedDatabases: [] as { databaseId: string; name: string; cause: string; state: string | null; reason: string; kept: number; sets: string[] }[],
};
const PAGING = { databaseId: "d-paging", name: "Paging", cause: "read-only", state: "rewound", reason: "This replica went back.", kept: 7, sets: [SET.name] };
const OLD = { databaseId: "d-old", name: "Old inventory", cause: "unavailable", state: null, reason: "level 2 database; this server opens level 4 only", kept: 1, sets: [SET.name] };

function start(path: string, routes: Record<string, Answer | ((sent: Sent) => Answer)> = {}) {
  const server = fakeFetch({
    "GET /api/v0/me": { body: ADA },
    "GET /api/v0/server/settings": { body: VIEW, headers: { etag: '"settings-v1"' } },
    "GET /api/v0/server/status": { body: STATUS },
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

const box = (name: string) => screen.getByRole("textbox", { name });

describe("Server settings", () => {
  it("shows the settings grouped, the restart ones tagged, and the certificate's expiry", async () => {
    start("/server/settings");
    expect(await screen.findByRole("group", { name: "General" })).toBeTruthy();
    expect(box("Server name")).toHaveProperty("value", "office-1");
    expect(box("Public address restart")).toHaveProperty("value", "https://office-1.example.org");
    expect(screen.getByRole("radio", { name: "Served by this server" })).toHaveProperty("checked", true);
    expect(box("Certificate file restart")).toHaveProperty("value", "/data/tls/fullchain.pem");
    expect(screen.getByText(/^Certificate valid until Feb 18, 2027\./)).toBeTruthy();
    expect(screen.getByText("Set (never shown)")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Nightly maintenance at" })).toHaveProperty("value", "3");
    expect(box("Time zone")).toHaveProperty("placeholder", "America/Los_Angeles (server's own)");
    expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull();
  });

  it("saves every setting with the version it read, and says what waits for a restart", async () => {
    const saved = { ...SAVED, sessionMaxDays: 8, oidcClientId: "next" };
    const server = start("/server/settings", {
      "PUT /api/v0/server/settings": { body: { ...VIEW, saved, running: { ...SAVED, sessionMaxDays: 8 } }, headers: { etag: '"settings-v2"' } },
    });
    const user = userEvent.setup();
    await user.clear(await screen.findByRole("textbox", { name: "Longest session (days)" }));
    await user.type(box("Longest session (days)"), "8");
    await user.clear(box("Client ID restart"));
    await user.type(box("Client ID restart"), "next");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. Settings marked restart take effect when the server restarts; the rest are in effect now.")).toBeTruthy();
    const put = server.sent.find((s) => s.method === "PUT");
    expect(put?.headers["if-match"]).toBe('"settings-v1"');
    expect(put?.body).toEqual(saved);
    expect(screen.getByText("Saved, waiting for a restart. Running now: cromdb.")).toBeTruthy();
    expect(screen.getByText(/restart the server to apply them/)).toBeTruthy();
  });

  it("asks before unsaved settings are left from the menu", async () => {
    start("/server/settings", { "GET /api/v0/databases": { body: { databases: [], unavailable: [] } } });
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Server name" }), "-b");
    await user.click(within(screen.getByRole("navigation", { name: "Main menu" })).getByRole("link", { name: "Databases" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Leave without saving?" });
    expect(dialog.textContent).toContain("Your changes to the server settings will be lost.");
    await user.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(box("Server name")).toHaveProperty("value", "office-1-b");
    await user.click(within(screen.getByRole("navigation", { name: "Main menu" })).getByRole("link", { name: "Databases" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave" }));
    expect(await screen.findByRole("heading", { name: "Databases", level: 1 })).toBeTruthy();
  });

  it("shows the new server name in the header once it is saved", async () => {
    let name = "office-1";
    start("/server/settings", {
      "GET /api/v0/me": () => ({ body: { ...ADA, serverName: name } }),
      "PUT /api/v0/server/settings": (sent) => {
        name = (sent.body as { serverName: string }).serverName;
        const saved = { ...SAVED, serverName: name };
        return { body: { ...VIEW, saved, running: saved }, headers: { etag: '"settings-v2"' } };
      },
    });
    const user = userEvent.setup();
    expect((await screen.findByText("office-1", { selector: "strong" })).textContent).toBe("office-1");
    await user.clear(await screen.findByRole("textbox", { name: "Server name" }));
    await user.type(box("Server name"), "office-2");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("office-2", { selector: "strong" })).toBeTruthy();
  });

  it("puts the server's refusal at the setting it names", async () => {
    start("/server/settings", {
      "PUT /api/v0/server/settings": { status: 400, body: { error: { code: "INVALID_INPUT", message: "maintenanceTimeZone must be an IANA time zone", details: { path: "/maintenanceTimeZone" } } } },
    });
    const user = userEvent.setup();
    await user.type(await screen.findByRole("textbox", { name: "Time zone" }), "Mars/Base");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("maintenanceTimeZone must be an IANA time zone")).toBeTruthy();
    expect(box("Time zone").getAttribute("aria-invalid")).toBe("true");
  });

  it("lists apps on other addresses, sends them without empty rows, and shows a refusal at its row", async () => {
    const server = start("/server/settings", {
      "PUT /api/v0/server/settings": {
        status: 400,
        body: { error: { code: "INVALID_INPUT", message: "allowedOrigins lists https://app.example.org twice", details: { path: "/allowedOrigins/1" } } },
      },
    });
    const user = userEvent.setup();
    const card = await screen.findByRole("group", { name: "Apps on other addresses" });
    expect(card.textContent).toContain("No apps listed.");
    const add = within(card).getByRole("button", { name: "Add an app" });
    await user.click(add);
    await user.keyboard("https://app.example.org");
    await user.click(add);
    await user.click(add);
    await user.keyboard("https://app.example.org");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await within(card).findByText("https://app.example.org is in the list already.")).toBeTruthy();
    expect(box("App address 3").getAttribute("aria-invalid")).toBe("true");
    expect(box("App address 1").getAttribute("aria-invalid")).toBeNull();
    const put = server.sent.find((s) => s.method === "PUT");
    expect((put?.body as { allowedOrigins: string[] }).allowedOrigins).toEqual(["https://app.example.org", "https://app.example.org"]);
    // Remove the empty row: focus stays in the list.
    await user.click(within(card).getByRole("button", { name: "Remove app address 2" }));
    expect(document.activeElement).toBe(box("App address 2"));
  });

  it("shows the server's warnings under the saved address they are about", async () => {
    start("/server/settings", {
      "GET /api/v0/server/settings": {
        body: {
          ...VIEW,
          saved: { ...SAVED, allowedOrigins: ["https://app.office-1.example.org", "https://shop.example.com"] },
          running: { ...SAVED, allowedOrigins: ["https://app.office-1.example.org", "https://shop.example.com"] },
          allowedOriginWarnings: [{ origin: "https://shop.example.com", reason: "otherSite", message: "Sign-in won't reach an app on https://shop.example.com." }],
        },
        headers: { etag: '"settings-v1"' },
      },
    });
    const card = await screen.findByRole("group", { name: "Apps on other addresses" });
    expect(box("App address 2").getAttribute("aria-describedby")).not.toBeNull();
    expect(box("App address 1").getAttribute("aria-describedby")).toBeNull();
    expect(within(card).getByText("Sign-in won't reach an app on https://shop.example.com.")).toBeTruthy();
    expect(card.textContent).not.toContain("restart");
  });

  it("asks before a plain http address, and saves it only when told to", async () => {
    const server = start("/server/settings", {
      "PUT /api/v0/server/settings": (sent) =>
        (sent.body as { allowPlainHttp?: boolean }).allowPlainHttp === true
          ? { body: VIEW, headers: { etag: '"settings-v2"' } }
          : { status: 400, body: { error: { code: "INVALID_INPUT", message: "The public address is plain http://", details: { path: "/publicUrl", reason: "plainHttp" } } } },
    });
    const user = userEvent.setup();
    await user.clear(await screen.findByRole("textbox", { name: "Public address restart" }));
    await user.type(box("Public address restart"), "http://office-1.example.org");
    await user.click(screen.getByRole("radio", { name: "Off (plain HTTP, trusted networks only)" }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Use plain HTTP?" });
    await user.click(within(dialog).getByRole("button", { name: "Save with plain HTTP" }));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    const puts = server.sent.filter((s) => s.method === "PUT");
    expect(puts.map((s) => (s.body as { allowPlainHttp?: boolean }).allowPlainHttp)).toEqual([undefined, true]);
  });

  it("stops saving when someone saved meanwhile, until reloaded", async () => {
    start("/server/settings", { "PUT /api/v0/server/settings": { status: 412, body: { error: { code: "STALE_VERSION", message: "Changed" } } } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Save settings" }));
    expect(await screen.findByText(/Someone saved the settings since you opened this page/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save settings" })).toHaveProperty("disabled", true);
  });

  it("replaces the client secret without ever reading it", async () => {
    const server = start("/server/settings", { "PUT /api/v0/server/client-secret": { status: 204 } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Replace the client secret" }));
    await user.type(screen.getByLabelText("Client secret restart"), "s3cret");
    await user.click(screen.getByRole("button", { name: "Save secret" }));
    expect(await screen.findByText("Replaced, waiting for a restart: the new client secret is used from the next start.")).toBeTruthy();
    expect(screen.getByText(/Some are waiting for one: restart the server to apply them\./)).toBeTruthy();
    expect(server.sent.find((s) => s.url === "/api/v0/server/client-secret")?.body).toEqual({ secret: "s3cret" });
  });

  it("counts a client secret replaced since the start as waiting, with Restart now", async () => {
    start("/server/settings", {
      "GET /api/v0/server/settings": { body: { ...VIEW, canRestart: true, clientSecretWaiting: true }, headers: { etag: '"settings-v1"' } },
    });
    expect(await screen.findByText("Replaced, waiting for a restart: the new client secret is used from the next start.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Restart now" })).toBeTruthy();
  });

  it("shows a listen address given at the start read only, and doesn't wait for it", async () => {
    start("/server/settings", {
      "GET /api/v0/server/settings": { body: { ...VIEW, listenFixed: "0.0.0.0:8080", running: { ...SAVED, listen: "0.0.0.0:8080" } }, headers: { etag: '"settings-v1"' } },
    });
    const listen = await screen.findByRole("textbox", { name: "Listen address" });
    expect(listen).toHaveProperty("value", "0.0.0.0:8080");
    expect(listen).toHaveProperty("readOnly", true);
    expect(screen.getByText("Set when the server was started (--listen), so this setting isn't used.")).toBeTruthy();
    expect(screen.queryByText(/^Saved, waiting for a restart/)).toBeNull();
    expect(screen.queryByText(/Some are waiting for one/)).toBeNull();
  });

  it("offers Restart now when something starts the server again, after asking", async () => {
    const server = start("/server/settings", {
      "GET /api/v0/server/settings": { body: { ...VIEW, canRestart: true, saved: { ...SAVED, oidcClientId: "next" } }, headers: { etag: '"settings-v1"' } },
      "POST /api/v0/server/restart": { status: 202, body: { restarting: true } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Restart now" }));
    await user.click(within(screen.getByRole("alertdialog", { name: "Restart the server?" })).getByRole("button", { name: "Restart now" }));
    expect(await screen.findByText("Restarting. This page reloads when the server answers again.")).toBeTruthy();
    expect(server.sent.some((s) => s.method === "POST" && s.url === "/api/v0/server/restart")).toBe(true);
  });
});

describe("Status and Servers", () => {
  const withUpdate = (update: Record<string, unknown>) => ({ "GET /api/v0/server/status": { body: { ...STATUS, update } } });

  it("says the update check is off, with the way to turn it on", async () => {
    start("/server/status");
    const updates = await screen.findByRole("region", { name: "Updates" });
    expect(updates.textContent).toBe("UpdatesUpdate check is off. Turn it on in Settings.");
    expect(within(updates).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/server/settings");
  });

  it("says when it hasn't checked yet, is up to date, or couldn't reach GitHub", async () => {
    start("/server/status", withUpdate({ state: "pending", checkedAt: null, latest: null, changesUrl: null }));
    expect((await screen.findByRole("region", { name: "Updates" })).textContent).toBe("UpdatesNot checked yet.");
    cleanup();
    start("/server/status", withUpdate({ state: "current", checkedAt: "2026-11-20T10:00:00.000Z", latest: null, changesUrl: null }));
    expect((await screen.findByRole("region", { name: "Updates" })).textContent).toMatch(/^UpdatesUp to date\. Last checked .+\.$/);
    cleanup();
    start("/server/status", withUpdate({ state: "failed", checkedAt: "2026-11-20T10:00:00.000Z", latest: null, changesUrl: null }));
    expect((await screen.findByRole("region", { name: "Updates" })).textContent).toMatch(/^UpdatesLast checked .+: could not reach GitHub\.$/);
  });

  it("shows a newer version with what changed and the steps, the Docker ones and a line for the rest", async () => {
    const changes = "https://github.com/skaife/cromdb/blob/server-v0.9.0/packages/server/CHANGELOG.md";
    start("/server/status", withUpdate({ state: "available", checkedAt: "2026-11-20T10:00:00.000Z", latest: "0.9.0", changesUrl: changes }));
    const updates = await screen.findByRole("region", { name: "Updates" });
    expect(within(updates).getByText("CromDB Server 0.9.0 is available (this server runs 0.2.0)")).toBeTruthy();
    expect(within(updates).getByRole("link", { name: "What changed" }).getAttribute("href")).toBe(changes);
    expect(within(updates).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Back up first (the guide's Backups): an older version can't open the data once a newer one has.",
      "Set CROMDB_VERSION=0.9.0 in .env.",
      "docker compose pull",
      "docker compose up -d",
    ]);
    expect(within(updates).getByRole("link", { name: "the guide's Backups" }).getAttribute("href")).toBe("https://github.com/skaife/cromdb/blob/server-v0.9.0/docker/README.md#backups");
    expect(within(updates).getByRole("link", { name: "server README" }).getAttribute("href")).toBe("https://github.com/skaife/cromdb/blob/server-v0.9.0/packages/server/README.md#upgrading");
    for (const link of within(updates).getAllByRole("link")) expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("turns the update check on from Settings, in its own group", async () => {
    const server = start("/server/settings", {
      "PUT /api/v0/server/settings": (sent) => ({ body: { ...VIEW, saved: sent.body, running: sent.body }, headers: { etag: '"settings-v2"' } }),
    });
    const user = userEvent.setup();
    const group = await screen.findByRole("group", { name: "Updates" });
    const box = within(group).getByRole("checkbox", { name: "Tell me when a newer version is published" });
    expect(box).toHaveProperty("checked", false);
    expect(within(group).getByText(/contacts github\.com about once a day/)).toBeTruthy();
    expect(within(group).queryByText("restart")).toBeNull();
    await user.click(box);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Saved. In effect now.")).toBeTruthy();
    expect(server.sent.find((s) => s.method === "PUT")?.body).toMatchObject({ updateCheck: true });
  });

  it("shows the server, the databases, and each database's maintenance", async () => {
    start("/server/status");
    const server = await screen.findByRole("region", { name: "Server" });
    expect(server.textContent).toMatch(/Server 0\.2\.0 · driver 0\.2\.0 · engine 0\.8\.0/);
    expect(screen.getByRole("region", { name: "Databases" }).textContent).toMatch(/4 available, 1 unavailable/);
    expect(screen.getByRole("region", { name: "Last maintenance" }).textContent).toMatch(/12 deletions removed, 1 database failed/);
    const unavailable = within(screen.getByRole("region", { name: "Unavailable databases" })).getAllByRole("row")[1] as HTMLElement;
    expect(unavailable.textContent).toMatch(/^Old inventorylevel 2 database; this server opens level 4 onlyServer start, /);
    const failed = within(screen.getByRole("region", { name: "Maintenance by database" })).getAllByRole("row")[2] as HTMLElement;
    expect(failed.textContent).toMatch(/Failed: disk full$/);
  });

  it("has nothing that needs attention when no file went back and bookmarks are kept", async () => {
    start("/server/status");
    await screen.findByRole("region", { name: "Server" });
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
  });

  it("shows old files put back, replicas another server refused, and bookmarks it can't keep, with what to do", async () => {
    const old = { noticedAt: "2026-12-30T14:02:00.000Z", found: "backups", fileChangeAt: "2026-12-28T09:15:00.000Z", lastKnownAt: "2026-12-30T13:58:00.000Z", newReplicaAt: null, replaced: null };
    const databases = {
      ...STATUS.databases,
      oldFiles: [
        { databaseId: "d-1", name: "Sales tickets", shared: true, oldFile: old },
        { databaseId: "d-2", name: "Notes", shared: false, oldFile: old },
        { databaseId: "d-3", name: "Done nearly", shared: true, oldFile: { ...old, newReplicaAt: "2026-12-30T15:00:00.000Z", replaced: "x" } },
      ],
      rewound: [{ databaseId: "d-4", name: "Ledger" }],
    };
    const bookmarks = { dataProblem: "it is full", inBackups: true, backupsProblem: "it is read only", unchecked: [{ databaseId: "d-5", name: "Plans" }] };
    start("/server/status", { "GET /api/v0/server/status": { body: { ...STATUS, databases, bookmarks } } });
    const region = await screen.findByRole("region", { name: "Needs attention" });
    expect([...region.querySelectorAll(".attention-list > li")].map((item) => item.querySelector("strong")?.textContent)).toEqual([
      "This server's whole data folder was probably put back as it was earlier.",
      "Sales tickets: an old file of this database was put back.",
      "Notes: an old file of this database was put back.",
      "Done nearly: one step left after an old file was put back.",
      "Ledger: another server found that this replica went back.",
      "Plans: couldn't be checked at the last start.",
      "An old database file put back may not be noticed.",
      "An old data folder put back whole may not be noticed.",
    ]);
    expect(region.textContent).toContain("in the backups folder: it is read only.");
  });

  it("says to set the server up anew once the others refuse it because its whole data folder went back", async () => {
    const databases = { ...STATUS.databases, directoryWentBack: true };
    start("/server/status", { "GET /api/v0/server/status": { body: { ...STATUS, databases, bookmarks: { ...STATUS.bookmarks, inBackups: false } } } });
    const region = await screen.findByRole("region", { name: "Needs attention" });
    expect(within(region).getAllByRole("listitem").length).toBe(4);
    expect(region.textContent).toContain("Set this server up anew and join it to the deployment again");
    expect(screen.getByRole("region", { name: "Last backup" }).textContent).toContain("With no backups folder, an old data folder put back whole isn't noticed at a start.");
  });

  it("shows the last backup and the free space where the data and the backups are", async () => {
    start("/server/status");
    expect((await screen.findByRole("region", { name: "Last backup" })).textContent).toMatch(/4\.2 MB/);
    const storage = screen.getByRole("region", { name: "Storage" }).textContent;
    expect(storage).toContain("Data: 12.4 GB free of 50.0 GB");
    expect(storage).toContain("Backups: 12.3 GB free of 50.0 GB");
  });

  it("warns about each database the newest backup skipped, and says what is kept", async () => {
    start("/server/status", { "GET /api/v0/server/status": { body: { ...STATUS, backups: { ...STATUS.backups, skippedDatabases: [PAGING, OLD] } } } });
    const warnings = await screen.findByRole("region", { name: "Warnings" });
    expect(within(warnings).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      'Warning - Skipped: "Paging" is read-only (rewound). Its last 7 backups are kept until a backup includes it again, once it is restored or gets a new replica.',
      'Warning - Skipped: "Old inventory" couldn\'t be opened (level 2 database; this server opens level 4 only). Its last backup is kept until it is fixed.',
    ]);
  });

  it("has no warnings while every database can change", async () => {
    start("/server/status");
    await screen.findByRole("region", { name: "Server" });
    expect(screen.queryByRole("region", { name: "Warnings" })).toBeNull();
  });

});

const FP = { a: "3F2A 91C0 7B11 0A0A 1111 2222 3333 4444", b: "9B9B 0C0C 1D1D 2E2E 3F3F 4A4A 5B5B 6C6C", c: "AAAA BBBB CCCC DDDD EEEE FFFF 0000 1111" };
const link = (runner: string, peer: string, runHere: boolean, sync: Record<string, unknown> | null = null) => ({
  linkId: `${runner}-${peer}`,
  runner,
  peer,
  status: "active",
  createdAt: "2026-11-30T10:00:00.000Z",
  runHere,
  plainHttp: false,
  sync,
  served: runHere ? null : { lastAt: "2026-12-01T10:00:00.000Z", received: 2 },
});
const SYNCED = { lastAttemptAt: "2026-12-01T10:00:00.000Z", lastSuccessAt: "2026-12-01T10:00:00.000Z", reachable: true, since: "2026-12-01T09:00:00.000Z", error: null, received: 3, sent: 1, running: false, databases: [], failures: 0, nextAt: "2026-12-01T10:01:00.000Z" };
const server = (serverId: string, name: string, extra: Record<string, unknown> = {}) => ({
  serverId,
  name,
  publicUrl: `https://${name}.example.org`,
  fingerprint: FP[serverId as keyof typeof FP],
  version: "0.6.0",
  versionDiffers: false,
  joinedAt: "2026-11-30T10:00:00.000Z",
  approvedBy: "p-ada",
  removed: null,
  self: false,
  directoryHome: false,
  links: [],
  daysLeft: null,
  ...extra,
});
const SERVERS = {
  serverId: "a",
  fingerprint: FP.a,
  removed: false,
  directoryHome: { home: "a", generation: 1, kind: "start", at: "2026-11-30T10:00:00.000Z", state: "home", waitingFor: [], homeRemoved: false },
  servers: [
    server("a", "office-1", { self: true, directoryHome: true }),
    server("b", "office-2", { links: [link("a", "b", true, SYNCED)] }),
    server("c", "office-3", { version: "0.5.9", versionDiffers: true, links: [link("c", "a", false)] }),
  ],
  joinRequests: [
    {
      requestId: "r-1",
      serverId: "d",
      name: "office-4",
      publicUrl: "https://office-4.example.org",
      address: "192.0.2.7",
      version: "0.6.0",
      versionDiffers: false,
      fingerprint: "1234 5678 9ABC DEF0 1234 5678 9ABC DEF0",
      receivedAt: "2026-12-01T10:00:00.000Z",
      expiresAt: "2026-12-02T10:00:00.000Z",
    },
  ],
  syncIntervalSeconds: 60,
  writesHeld: [],
};

describe("Servers", () => {
  it("says what waits for a first sync, and takes changes now after warning", async () => {
    const held = { ...SERVERS, writesHeld: [{ databaseId: "dir", name: "Directory", directory: true, holders: ["b"] }, { databaseId: "d-1", name: "Sales tickets", directory: false, holders: ["b"] }] };
    const server = start("/server/servers", {
      "GET /api/v0/server/servers": { body: held },
      "POST /api/v0/server/writes/take": { body: { released: held.writesHeld } },
    });
    const banner = (await screen.findByText(/^Changes to people and invitations/)).closest(".banner") as HTMLElement;
    expect(banner.textContent).toContain('Changes to people and invitations (the directory) and "Sales tickets" wait until this server has synced with another server that holds them');
    const user = userEvent.setup();
    await user.click(within(banner).getByRole("button", { name: "Take changes now…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Take changes now, before a first sync?" });
    expect(dialog.textContent).toContain("This is logged with your name.");
    await user.click(within(dialog).getByRole("button", { name: "Take changes now" }));
    expect(await screen.findByText('Changes are taken now: people and invitations (the directory) and "Sales tickets".')).toBeTruthy();
    expect(server.sent.find((s) => s.method === "POST")?.body).toEqual({});
  });

  it("shows retries after failures, and days left, red under a week", async () => {
    const failing = { ...SYNCED, reachable: false, error: { failure: "unreachable", code: null, message: "office-2 can't be reached" }, failures: 3, nextAt: "2026-12-01T12:04:00.000Z" };
    const view = {
      ...SERVERS,
      servers: [server("a", "office-1", { self: true }), server("b", "office-2", { links: [link("a", "b", true, failing)], daysLeft: { days: 5, databaseId: "d-1", name: "Sales tickets" } }), server("c", "office-3", { daysLeft: { days: 40, databaseId: "d-2", name: "Notes" } })],
    };
    start("/server/servers", { "GET /api/v0/server/servers": { body: view } });
    const table = await screen.findByRole("table", { name: "The servers in this deployment" });
    const rows = within(table).getAllByRole("row");
    expect(rows[2]?.textContent).toMatch(/3 rounds failed in a row: the next runs by itself .+, or at once with Sync now\./);
    expect(within(rows[2] as HTMLElement).getByText("5 days left").className).toBe("badge red");
    expect(within(rows[3] as HTMLElement).getByText("40 days left").className).toBe("muted");
  });

  it("lists every server with how this one syncs with it, its version and fingerprint", async () => {
    start("/server/servers", { "GET /api/v0/server/servers": { body: SERVERS } });
    const table = await screen.findByRole("table", { name: "The servers in this deployment" });
    const rows = within(table).getAllByRole("row").slice(1) as HTMLElement[];
    expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual(["office-1Directory home", "office-2", "office-3"]);
    expect(rows[0]?.textContent).toContain("This server");
    expect(rows[1]?.textContent).toMatch(/Reachable.+3 in, 1 out/);
    expect(within(rows[1] as HTMLElement).getByRole("button", { name: "Sync now: office-2" })).toBeTruthy();
    expect(rows[2]?.textContent).toContain("Run by office-3");
    expect(rows[2]?.textContent).toContain("Runs 0.5.9; this server runs 0.6.0");
    expect(within(rows[2] as HTMLElement).getByRole("button", { name: "Revoke link: office-3" })).toBeTruthy();
    expect(rows[2]?.textContent).toMatch(/, by office-3, 2 in/);
    // office-3 runs the link to this server: no second link the other way.
    expect(within(rows[2] as HTMLElement).queryByRole("button", { name: "Link: office-3" })).toBeNull();
    expect(rows[2]?.textContent).toContain(FP.c);
    expect(screen.getByText(/This server's key fingerprint:/).textContent).toContain(FP.a);
  });

  it("approves a join only after showing both fingerprints to compare", async () => {
    const approved = vi.fn(() => ({ body: { ...SERVERS, joinRequests: [] } }));
    const fake = start("/server/servers", { "GET /api/v0/server/servers": { body: SERVERS }, "POST /api/v0/server/join-requests/r-1/approve": approved });
    const user = userEvent.setup();
    const requests = await screen.findByRole("table", { name: "Servers asking to join this deployment" });
    expect(within(requests).getAllByRole("row")[1]?.textContent).toContain("from 192.0.2.7");
    await user.click(within(requests).getByRole("button", { name: "Approve office-4" }));
    const dialog = screen.getByRole("alertdialog", { name: "Let office-4 join?" });
    expect(dialog.textContent).toContain("1234 5678 9ABC DEF0 1234 5678 9ABC DEF0");
    expect(dialog.textContent).toContain(FP.a);
    await user.click(within(dialog).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/Approved office-4\./)).toBeTruthy();
    expect(fake.sent.some((sent) => sent.method === "POST" && sent.url.endsWith("/join-requests/r-1/approve"))).toBe(true);
  });

  it("removes a server after saying what that does, and offers to take over the home it had", async () => {
    const home = { ...SERVERS, servers: [server("a", "office-1", { self: true }), server("b", "office-2", { directoryHome: true, links: [link("a", "b", true, SYNCED)] })], directoryHome: { ...SERVERS.directoryHome, home: "b", state: "elsewhere" } };
    const fake = start("/server/servers", {
      "GET /api/v0/server/servers": { body: home },
      "POST /api/v0/server/servers/b/remove": { body: { server: home.servers[1], directoryHome: true, databases: [{ databaseId: "d-1", name: "Sales tickets", heldHere: true, holders: ["a"] }, { databaseId: "d-2", name: "Paging", heldHere: false, holders: [] }] } },
      "POST /api/v0/server/databases/d-1/home/take-over": { body: {} },
      "POST /api/v0/server/directory-home/take-over": { body: home },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove: office-2" }));
    const confirm = screen.getByRole("alertdialog", { name: "Remove office-2 for good?" });
    expect(within(confirm).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Its links are revoked on every server, as the removal reaches each.",
      "Its replica of the directory is retired: anything it writes from now on is refused everywhere.",
      "It can never join again. A machine set up anew joins as a new server.",
      "Whatever only it holds is lost, unless a backup of it survives.",
      "It is the directory's home: you can make this server the home next.",
    ]);
    await user.click(within(confirm).getByRole("button", { name: "Remove" }));
    // Step 1b: everything it was the home of, taken over here where this server holds it.
    const offer = await screen.findByRole("alertdialog", { name: "office-2 was the home of the directory and 2 databases" });
    expect(within(offer).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["The directory", "Sales tickets", "Paging: held by no server left; take it over there"]);
    await user.click(within(offer).getByRole("button", { name: "Make this server their home" }));
    expect(await screen.findByText(/took over the directory's home, "Sales tickets"\./)).toBeTruthy();
    expect(fake.sent.filter((sent) => sent.method === "POST").map((sent) => sent.url)).toEqual([
      "/api/v0/server/servers/b/remove",
      "/api/v0/server/directory-home/take-over",
      "/api/v0/server/databases/d-1/home/take-over",
    ]);
  });

  it("says what a takeover waits for, and when another server won", async () => {
    const pending = { ...SERVERS, directoryHome: { ...SERVERS.directoryHome, kind: "takeover", generation: 2, state: "pending", waitingFor: ["c"] } };
    start("/server/servers", { "GET /api/v0/server/servers": { body: pending } });
    expect((await screen.findByText(/still waiting for office-3/)).textContent).toMatch(/^This server took over the directory's home\. .+; still waiting for office-3\.$/);
    expect(screen.getByRole("button", { name: "Make it the home now" })).toBeTruthy();
    cleanup();
    start("/server/servers", { "GET /api/v0/server/servers": { body: { ...SERVERS, directoryHome: { ...SERVERS.directoryHome, home: "b", state: "lost" } } } });
    expect(await screen.findByText("office-2 became the directory's home instead of this server, which took it over at the same time.")).toBeTruthy();
  });
});

describe("When a server is lost", () => {
  const holder = (serverId: string, name: string) => ({ serverId, name, publicUrl: `https://${name}.example.org`, instanceId: `i-${serverId}` });
  const home = (serverId: string, name: string, extra: Record<string, unknown> = {}) => ({ serverId, name, publicUrl: null, here: serverId === "a", state: serverId === "a" ? "home" : "elsewhere", kind: "start", generation: 1, removed: false, waitingFor: [], ...extra });
  const catalogEntry = (databaseId: string, name: string, holders: ReturnType<typeof holder>[], at: ReturnType<typeof home>) => ({
    databaseId,
    name,
    createdAt: "2026-11-30T10:00:00.000Z",
    createdBy: "p-ada",
    here: holders.some((h) => h.serverId === "a"),
    home: at,
    holders,
  });
  const CATALOG = {
    databases: [
      catalogEntry("d-1", "Sales tickets", [holder("a", "office-1"), holder("b", "office-2")], home("a", "office-1")),
      catalogEntry("d-2", "Notes", [holder("a", "office-1")], home("a", "office-1")),
      catalogEntry("d-3", "Paging", [holder("c", "office-3")], home("c", "office-3")),
    ],
  };

  it("shows the databases at risk, the replicas here, and what losing each server would mean", async () => {
    start("/server/servers/lost", { "GET /api/v0/server/servers": { body: SERVERS }, "GET /api/v0/server/databases": { body: CATALOG } });
    expect(await screen.findByRole("heading", { level: 1, name: "When a server is lost" })).toBeTruthy();
    const risky = await screen.findByRole("table", { name: "Databases on one server only" });
    expect(within(risky).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual(["NotesThis server", "Pagingoffice-3"]);
    expect(within(risky).getByRole("link", { name: "Notes" }).getAttribute("href")).toBe("/databases/d-2/replicas");
    const here = screen.getByRole("table", { name: "The databases this server holds, and the other servers that hold them" });
    const rows = within(here).getAllByRole("row").slice(1) as HTMLElement[];
    expect(rows.map((row) => row.textContent)).toEqual(["Sales ticketsoffice-2This serverGet a new replica…", "NotesOnly hereThis server"]);
    expect(within(rows[1] as HTMLElement).queryByRole("button")).toBeNull();
    const losing = screen.getByRole("table", { name: "What losing each other server would mean" });
    expect(within(losing).getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([
      "office-2Nothing is lost: every database it holds is on another server too, and it is the home of none.",
      'office-3Only it holds "Paging"; it is the home of "Paging".',
    ]);
  });

  it("says when every database is on two servers", async () => {
    start("/server/servers/lost", { "GET /api/v0/server/servers": { body: SERVERS }, "GET /api/v0/server/databases": { body: { databases: [CATALOG.databases[0]] } } });
    expect(await screen.findByText("Every database is on at least two servers: losing one server loses none of them.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Databases on one server only" })).toBeNull();
  });

  it("gets a new replica in place of the one here, after saying what that does", async () => {
    const fake = start("/server/servers/lost", {
      "GET /api/v0/server/servers": { body: SERVERS },
      "GET /api/v0/server/databases": { body: CATALOG },
      "POST /api/v0/server/databases/d-1/new-replica": { body: { delivery: "now", from: "b", fromName: "office-2" } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Get a new replica: Sales tickets" }));
    const dialog = screen.getByRole("alertdialog", { name: 'Get a new replica of "Sales tickets"?' });
    expect(dialog.textContent).toContain("If this server's replica can join office-2 again, it does, and keeps all it holds.");
    await user.click(within(dialog).getByRole("button", { name: "Get a new replica" }));
    expect(await screen.findByText(/^A new replica of "Sales tickets" from office-2 is in place\. The old file is kept for 30 days/)).toBeTruthy();
    expect(fake.sent.filter((sent) => sent.method === "POST").map((sent) => sent.url)).toEqual(["/api/v0/server/databases/d-1/new-replica"]);
  });

  it("is linked from the Servers page", async () => {
    start("/server/servers", { "GET /api/v0/server/servers": { body: SERVERS } });
    expect((await screen.findByRole("link", { name: "When a server is lost" })).getAttribute("href")).toBe("/server/servers/lost");
  });
});

describe("A server joining a deployment", () => {
  const JOINING = {
    state: "waiting",
    since: "2026-12-01T10:00:00.000Z",
    server: { name: "office-2", publicUrl: "https://office-2.example.org", fingerprint: FP.b },
    joining: { address: "https://office-1.example.org", serverId: "a", name: "office-1", publicUrl: "https://office-1.example.org", fingerprint: FP.a },
    reason: null,
    lastError: null,
  };
  const joiningServer = (body: unknown) => ({
    "GET /api/v0/me": { status: 503, body: { error: { code: "JOINING", message: "This server is waiting to join a deployment" } } },
    "GET /api/v0/server/joining": { body },
  });

  it("shows both servers' fingerprints, without a login", async () => {
    start("/", joiningServer(JOINING));
    expect(await screen.findByRole("heading", { name: "office-2 is joining a deployment" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Waiting for a server admin of office-1 to approve it, on that server's Servers page.");
    const text = document.body.textContent ?? "";
    expect(text).toContain(FP.a);
    expect(text).toContain(FP.b);
    expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
  });

  it("says when it was refused, and how to ask again", async () => {
    start("/", joiningServer({ ...JOINING, state: "refused", reason: "Refused by office-1" }));
    expect((await screen.findByRole("status")).textContent).toBe("office-1 refused to let this server join.");
    expect(document.body.textContent).toContain('run "cromdb-server join-again"');
  });
});

describe("Backups", () => {
  it("says where backups go, the last one and the free space, and lists the sets newest first", async () => {
    start("/server/backups", { "GET /api/v0/server/backups": { body: BACKUPS } });
    expect((await screen.findByRole("region", { name: "Kept in" })).textContent).toMatch(/^Kept in\/backups12\.3 GB free of 50\.0 GBThe newest 7 kept/);
    expect(screen.getByRole("region", { name: "Last backup" }).textContent).toMatch(/4\.2 MB$/);
    const rows = within(screen.getByRole("region", { name: "The backup sets, scrollable" })).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect((rows[1] as HTMLElement).textContent).toMatch(/^2026-11-21T09-00-00Z.+Back up now3 \(1 skipped: Old inventory\)4\.2 MBRestore…$/);
    expect((rows[2] as HTMLElement).textContent).toMatch(/Nightly4/);
    expect(screen.getByRole("region", { name: "Keeping backups safe" }).textContent).toContain("isn't encrypted");
  });

  it("marks the sets kept for a read-only database, and warns about it", async () => {
    start("/server/backups", { "GET /api/v0/server/backups": { body: { ...BACKUPS, skippedDatabases: [PAGING] } } });
    expect((await screen.findByRole("region", { name: "Kept in" })).textContent).toContain("The newest 7 kept (Settings), and the last backups of each skipped database");
    const rows = within(screen.getByRole("region", { name: "The backup sets, scrollable" })).getAllByRole("row");
    expect((rows[1] as HTMLElement).textContent).not.toContain("Kept:");
    expect((rows[2] as HTMLElement).textContent).toContain('Kept: holds the last backups of "Paging", which is read-only');
    const skipped = screen.getByRole("region", { name: "Skipped databases" });
    expect(within(skipped).getByRole("listitem").textContent).toBe('Warning - Skipped: "Paging" is read-only (rewound). Its last 7 backups are kept until a backup includes it again, once it is restored or gets a new replica.');
  });

  it("starts a backup, follows it while it runs, then says what it made and lists it", async () => {
    let gets = 0;
    let started = false;
    const made = { ...SET, name: "2026-11-22T08-00-00Z", trigger: "manual" };
    const run = { running: true, trigger: "manual", startedAt: "2026-11-22T08:00:00.000Z", name: made.name };
    const server = start("/server/backups", {
      "GET /api/v0/server/backups": () => {
        if (!started) return { body: BACKUPS };
        gets++;
        // The first answer after the start says it is running; the next, that it finished.
        return gets === 1
          ? { body: { ...BACKUPS, running: true, current: run } }
          : { body: { ...BACKUPS, last: { at: "2026-11-22T08:00:03.000Z", ok: true, trigger: "manual", name: made.name, bytes: 4_200_000, skipped: 0 }, sets: [made, ...BACKUPS.sets] } };
      },
      "POST /api/v0/server/backups": () => {
        started = true;
        return { status: 202, body: run };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Back up now" }));
    expect((await screen.findByRole("button", { name: "Backing up…" })).hasAttribute("disabled")).toBe(true);
    expect((await screen.findByRole("status")).textContent).toMatch(/^A backup is running \(2026-11-22T08-00-00Z, started /);
    expect((await screen.findByText("Backed up: 2026-11-22T08-00-00Z, 4.2 MB.", undefined, { timeout: 4000 })).getAttribute("role")).toBe("status");
    expect(screen.getAllByText("2026-11-22T08-00-00Z").length).toBeGreaterThan(0);
    expect(server.sent.filter((s) => s.method === "POST" && s.url.endsWith("/api/v0/server/backups"))).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Back up now" }).hasAttribute("disabled")).toBe(false);
  });

  it("says how a run failed after it started, from its record", async () => {
    let started = false;
    let gets = 0;
    start("/server/backups", {
      "GET /api/v0/server/backups": () => {
        if (!started) return { body: BACKUPS };
        gets++;
        return gets === 1
          ? { body: { ...BACKUPS, running: true, current: { running: true, trigger: "manual", startedAt: "2026-11-22T08:00:00.000Z", name: "x" } } }
          : { body: { ...BACKUPS, last: { at: "2026-11-22T08:00:03.000Z", ok: false, trigger: "manual", error: "Backing up the directory failed: disk error" } } };
      },
      "POST /api/v0/server/backups": () => {
        started = true;
        return { status: 202, body: { running: true, trigger: "manual", startedAt: "2026-11-22T08:00:00.000Z", name: "x" } };
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Back up now" }));
    expect((await screen.findByRole("alert", undefined, { timeout: 4000 })).textContent).toBe("The backup failed: Backing up the directory failed: disk error");
  });

  it("says why a backup couldn't start", async () => {
    start("/server/backups", {
      "GET /api/v0/server/backups": { body: BACKUPS },
      "POST /api/v0/server/backups": { status: 507, body: { error: { code: "BACKUP_NO_SPACE", message: "Not enough free space in /backups" } } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Back up now" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not enough free space in /backups (BACKUP_NO_SPACE)");
  });

  it("shows a run already going when the page opens, and how it ends", async () => {
    let gets = 0;
    start("/server/backups", {
      "GET /api/v0/server/backups": () =>
        ++gets === 1
          ? { body: { ...BACKUPS, running: true, current: { running: true, trigger: "scheduled", startedAt: "2026-11-22T03:00:00.000Z", name: "2026-11-22T03-00-00Z" } } }
          : { body: { ...BACKUPS, last: { at: "2026-11-22T03:00:05.000Z", ok: true, trigger: "scheduled", name: "2026-11-22T03-00-00Z", bytes: 5_000_000, skipped: 0 } } },
    });
    expect((await screen.findByRole("status")).textContent).toMatch(/^A backup is running \(2026-11-22T03-00-00Z, started /);
    expect(screen.getByRole("button", { name: "Backing up…" }).hasAttribute("disabled")).toBe(true);
    expect(await screen.findByText("Backed up: 2026-11-22T03-00-00Z, 5.0 MB.", undefined, { timeout: 4000 })).toBeTruthy();
  });

  it("gets a new replica, then sends to Recover, for a database other servers hold", async () => {
    const detail = { ...SET, contents: [{ databaseId: "d-1", name: "Sales tickets", bytes: 1_200_000, onServer: true, otherHolders: [{ serverId: "s-2", name: "office-2" }] }] };
    const server = start("/server/backups", {
      "GET /api/v0/server/backups": { body: BACKUPS },
      [`GET /api/v0/server/backups/${SET.name}`]: { body: detail },
      "POST /api/v0/server/databases/d-1/new-replica": { body: { from: "s-2", fromName: "office-2", delivery: "now", replaced: "databases/replaced/abc.cromdb.2026-11-22T09-00-00Z" } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: `Restore from ${SET.name}` }));
    const panel = await screen.findByRole("region", { name: `Restore from ${SET.name}` });
    expect(within(panel).queryByRole("button", { name: "Restore Sales tickets" })).toBeNull();
    await user.click(await within(panel).findByRole("button", { name: "Get a new replica, then recover: Sales tickets" }));
    const dialog = await screen.findByRole("alertdialog", { name: `Get a new replica of "Sales tickets", then recover from ${SET.name}?` });
    expect(dialog.textContent).toContain('office-2 holds "Sales tickets" too. Put back in place, this backup would be a replica that went back, which they refuse.');
    await user.click(within(dialog).getByRole("button", { name: "Get a new replica" }));
    const status = await within(panel).findByRole("status");
    expect(status.textContent).toBe(
      `A new replica of "Sales tickets" from office-2 is in place. Now recover "Sales tickets" from ${SET.name} on its Backups tab, to accept or discard what only the backup has. Go to its Backups tab`,
    );
    expect(within(status).getByRole("link", { name: "Go to its Backups tab" }).getAttribute("href")).toBe("/databases/d-1/backups");
    expect(server.sent.filter((s) => s.method === "POST").map((s) => s.url)).toEqual(["/api/v0/server/databases/d-1/new-replica"]);
  });

  it("restores a database from a set, after asking, and says what it kept aside", async () => {
    const detail = { ...SET, contents: [{ databaseId: "d-1", name: "Sales tickets", bytes: 1_200_000, onServer: true, otherHolders: [] }, { databaseId: "d-gone", name: "Old notes", bytes: 300_000, onServer: false, otherHolders: [] }] };
    const server = start("/server/backups", {
      "GET /api/v0/server/backups": { body: BACKUPS },
      [`GET /api/v0/server/backups/${SET.name}`]: { body: detail },
      [`POST /api/v0/server/backups/${SET.name}/restore`]: (sent) => ({
        body: {
          databaseId: (sent.body as { databaseId: string }).databaseId,
          name: "Sales tickets",
          instanceId: "i-new",
          retired: "i-old",
          replaced: "databases/replaced/abc.cromdb.2026-11-22T09-00-00Z",
          registered: false,
        },
      }),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: `Restore from ${SET.name}` }));
    const panel = await screen.findByRole("region", { name: `Restore from ${SET.name}` });
    const rows = within(await within(panel).findByRole("region", { name: `The databases in ${SET.name}, scrollable` })).getAllByRole("row");
    expect((rows[1] as HTMLElement).textContent).toMatch(/^Sales tickets1\.2 MBYes/);
    expect((rows[2] as HTMLElement).textContent).toMatch(/^Old notes300 kBNo: restoring adds it/);

    await user.click(within(panel).getByRole("button", { name: "Restore Sales tickets" }));
    const dialog = await screen.findByRole("alertdialog", { name: `Restore "Sales tickets" from ${SET.name}?` });
    expect(dialog.textContent).toContain("What was written to it since then won't be in it");
    expect(dialog.textContent).toContain("its access lists go back to how they were then too: check them after restoring");
    // Cancel first: nothing is sent.
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(server.sent.filter((s) => s.method === "POST")).toHaveLength(0);

    await user.click(within(panel).getByRole("button", { name: "Restore Sales tickets" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Restore" }));
    expect((await within(panel).findByRole("status")).textContent).toBe(
      `Restored "Sales tickets" from ${SET.name}. The file it replaced is kept as databases/replaced/abc.cromdb.2026-11-22T09-00-00Z for 30 days.`,
    );
    expect(server.sent.find((s) => s.method === "POST")?.body).toEqual({ databaseId: "d-1" });
  });

  it("says why a database couldn't be restored", async () => {
    start("/server/backups", {
      "GET /api/v0/server/backups": { body: BACKUPS },
      [`GET /api/v0/server/backups/${SET.name}`]: { body: { ...SET, contents: [{ databaseId: "d-1", name: "Sales tickets", bytes: 1, onServer: true, otherHolders: [] }] } },
      [`POST /api/v0/server/backups/${SET.name}/restore`]: { status: 409, body: { error: { code: "RESTORE_REFUSED", message: "The backup was changed since it was made" } } },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: `Restore from ${SET.name}` }));
    await user.click(await screen.findByRole("button", { name: "Restore Sales tickets" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Restore" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The backup was changed since it was made (RESTORE_REFUSED)");
  });

  it("says backups are off, and how to turn them on", async () => {
    start("/server/backups", { "GET /api/v0/server/backups": { body: { ...BACKUPS, enabled: false, folder: null, last: null, space: null, sets: [] } } });
    expect((await screen.findByRole("region", { name: "Backups are off" })).textContent).toContain("--backups");
    expect(screen.queryByRole("button", { name: "Back up now" })).toBeNull();
  });
});
