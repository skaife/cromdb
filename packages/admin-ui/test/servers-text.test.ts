import { describe, expect, it } from "vitest";
import { homeBanner, lastSyncText, serverStatus, versionNote, type ServerEntry, type View } from "../src/screens/server/servers.ts";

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
  ...extra,
});
const run = (sync: Record<string, unknown> | null) => ({ linkId: "l", runner: "a", peer: "b", status: "active" as const, createdAt: "2026-11-30T10:00:00.000Z", runHere: true, plainHttp: false, sync: sync as never, served: null });

describe("what the Servers page says", () => {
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
