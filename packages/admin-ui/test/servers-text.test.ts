import { describe, expect, it } from "vitest";
import { daysLeftText, heldText, homeBanner, lastSyncText, retryText, serverStatus, versionNote, type ServerEntry, type View } from "../src/screens/server/servers.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const entry = (extra: Partial<ServerEntry> = {}): ServerEntry => ({
  serverId: "b",
  name: "office-2",
  publicUrl: "https://office-2.example.org",
  fingerprint: "x",
  version: "0.6.0",
  versionDiffers: false,
  joinedAt: "2026-11-30T10:00:00.000Z",
  approvedBy: "p",
  removed: null,
  self: false,
  directoryHome: false,
  links: [],
  daysLeft: null,
  ...extra,
});
const view = (servers: ServerEntry[], extra: Partial<View> = {}): View => ({
  serverId: "a",
  fingerprint: "y",
  removed: false,
  directoryHome: { home: "a", generation: 1, kind: "start", at: "2026-11-30T10:00:00.000Z", state: "home", waitingFor: [], homeRemoved: false },
  servers: [entry({ serverId: "a", name: "office-1", self: true }), ...servers],
  joinRequests: [],
  syncIntervalSeconds: 60,
  writesHeld: [],
  ...extra,
});
const run = (sync: Record<string, unknown> | null) => ({ linkId: "l", runner: "a", peer: "b", status: "active" as const, createdAt: "2026-11-30T10:00:00.000Z", runHere: true, plainHttp: false, sync: sync as never, served: null });

describe("what the Servers page says", () => {
  it("of rounds that keep failing: how many, and when the next runs", () => {
    const base = { lastAttemptAt: "2026-12-01T11:58:00.000Z", lastSuccessAt: null, reachable: false, since: "2026-12-01T11:50:00.000Z", error: { failure: "unreachable", code: null, message: "x" }, received: 0, sent: 0, running: false, databases: [] };
    expect(retryText(entry({ links: [run({ ...base, failures: 0, nextAt: "2026-12-01T11:59:00.000Z" })] }), NOW)).toBeUndefined();
    expect(retryText(entry({ links: [run({ ...base, failures: 1, nextAt: "2026-12-01T11:59:00.000Z" })] }), NOW)).toMatch(/^1 round failed: the next runs by itself Today, .+ \(it waits longer after each failure, up to 15 minutes\), or at once with Sync now\.$/);
    expect(retryText(entry({ links: [run({ ...base, failures: 3, nextAt: "2026-12-01T12:02:00.000Z" })] }), NOW)).toMatch(/^3 rounds failed in a row: /);
    expect(retryText(entry(), NOW)).toBeUndefined();
  });

  it("of the days left before a shared replica may go stale, urgent under 7", () => {
    expect(daysLeftText(entry())).toBeUndefined();
    expect(daysLeftText(entry({ daysLeft: { days: 60, databaseId: "d", name: "Ledger" } }))).toEqual({
      text: "60 days left",
      urgent: false,
      detail: '"Ledger": the days before this server\'s replica may go stale unless it takes another server\'s changes of it again.',
    });
    expect(daysLeftText(entry({ daysLeft: { days: 1, databaseId: "d", name: "Ledger" } }))).toMatchObject({ text: "1 day left", urgent: true });
    expect(daysLeftText(entry({ daysLeft: { days: -2, databaseId: "d", name: "Ledger" } }))).toMatchObject({ text: "May be stale now", urgent: true });
  });

  it("of what waits for a first sync", () => {
    const held = (name: string, directory = false) => ({ databaseId: name, name, directory, holders: ["b"] });
    expect(heldText([held("Directory", true)])).toBe("people and invitations (the directory)");
    expect(heldText([held("Directory", true), held("Ledger"), held("Notes")])).toBe('people and invitations (the directory), "Ledger" and "Notes"');
  });

  it("of a server this one syncs with: reachable, not reachable since, refused, or failed", () => {
    const ok = { lastAttemptAt: "2026-12-01T11:00:00.000Z", lastSuccessAt: "2026-12-01T11:00:00.000Z", reachable: true, since: "2026-12-01T10:00:00.000Z", error: null, received: 0, sent: 0, running: false, databases: [] };
    expect(serverStatus(view([]), entry({ links: [run(ok)] }), NOW)).toEqual({ label: "Reachable", tone: "green" });
    expect(lastSyncText(entry({ links: [run(ok)] }), NOW)).toMatch(/^Today, /);
    const down = { ...ok, reachable: false, error: { failure: "unreachable", code: null, message: "office-2 can't be reached" } };
    expect(serverStatus(view([]), entry({ links: [run(down)] }), NOW)).toMatchObject({ label: "Not reachable", tone: "red", detail: expect.stringMatching(/^Since Today, .+\. office-2 can't be reached$/) });
    const revoked = { ...ok, error: { failure: "revoked", code: "PEER_REVOKED", message: "This link was revoked" } };
    expect(serverStatus(view([]), entry({ links: [run(revoked)] }), NOW)).toMatchObject({ label: "Refused by office-2", tone: "red" });
    const proxy = { ...ok, error: { failure: "tooLarge", code: null, message: "A proxy refused it" } };
    expect(serverStatus(view([]), entry({ links: [run(proxy)] }), NOW)).toEqual({ label: "Sync failed", tone: "amber", detail: "A proxy refused it" });
    expect(serverStatus(view([]), entry({ links: [run(null)] }), NOW)).toEqual({ label: "Not synced yet", tone: "grey" });
    const theirs = { ...run(null), runner: "b", peer: "a", runHere: false, served: { lastAt: "2026-12-01T11:00:00.000Z", received: 4 } };
    expect(lastSyncText(entry({ links: [theirs] }), NOW)).toMatch(/^Today, .+, by office-2, 4 in$/);
  });

  it("of a removed server, one with no link, and this server once removed", () => {
    expect(serverStatus(view([]), entry({ removed: { at: "2026-12-01T11:00:00.000Z", by: "p", on: "a" } }), NOW)).toMatchObject({ label: "Removed", detail: expect.stringMatching(/ on office-1\.$/) });
    expect(serverStatus(view([]), entry(), NOW)).toMatchObject({ label: "No link" });
    expect(serverStatus(view([], { removed: true }), entry({ serverId: "a", self: true }), NOW)).toMatchObject({ label: "Removed", tone: "red" });
  });

  it("of versions only when they differ, and of the directory's home only when something is to be done", () => {
    expect(versionNote(view([]), entry())).toBeUndefined();
    expect(versionNote(view([]), entry({ version: "0.7.0", versionDiffers: true }))).toBe(
      "Runs 0.7.0; this server runs 0.6.0. Servers sync across versions while their database levels match, but upgrade them all when you can.",
    );
    expect(homeBanner(view([]))).toBeUndefined();
    const removed = view([entry()], { directoryHome: { home: "b", generation: 1, kind: "start", at: "x", state: "elsewhere", waitingFor: [], homeRemoved: true } });
    expect(homeBanner(removed)).toMatchObject({ tone: "danger", action: "takeOver", text: expect.stringMatching(/^The directory's home, office-2, was removed\./) });
    expect(homeBanner({ ...removed, removed: true })).toBeUndefined();
  });
});
