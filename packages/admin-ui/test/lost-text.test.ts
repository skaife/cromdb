import { describe, expect, it } from "vitest";
import { atRisk, copiesHere, exposures, exposureText, namesText, type CatalogEntry } from "../src/screens/server/lost.ts";
import type { ServerEntry, View } from "../src/screens/server/servers.ts";

const server = (serverId: string, name: string, extra: Partial<ServerEntry> = {}): ServerEntry => ({
  serverId,
  name,
  publicUrl: `https://${name}.example.org`,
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
const VIEW: View = {
  serverId: "a",
  fingerprint: "y",
  removed: false,
  directoryHome: { home: "b", generation: 1, kind: "start", at: "2026-11-30T10:00:00.000Z", state: "elsewhere", waitingFor: [], homeRemoved: false },
  servers: [
    server("a", "office-1", { self: true }),
    server("b", "office-2", { directoryHome: true }),
    server("c", "office-3"),
    server("d", "office-4", { removed: { at: "2026-12-01T10:00:00.000Z", by: "p", on: "a" } as never }),
  ],
  joinRequests: [],
  syncIntervalSeconds: 60,
  writesHeld: [],
};
const holder = (serverId: string) => ({ serverId, name: VIEW.servers.find((s) => s.serverId === serverId)?.name ?? serverId, publicUrl: "https://x", instanceId: `i-${serverId}` });
const entry = (databaseId: string, name: string, holders: string[], home: string): CatalogEntry => ({
  databaseId,
  name,
  createdAt: "2026-11-30T10:00:00.000Z",
  createdBy: "p",
  here: holders.includes("a"),
  home: { serverId: home, name: holder(home).name, publicUrl: null, here: home === "a", state: home === "a" ? "home" : "elsewhere", kind: "start", generation: 1, removed: false, waitingFor: [] },
  holders: holders.map(holder),
});
const CATALOG = [entry("d-1", "Sales", ["a", "b"], "a"), entry("d-2", "Notes", ["a"], "a"), entry("d-3", "Paging", ["c"], "c"), entry("d-4", "Rota", ["b", "c"], "b")];

describe("what the When a server is lost page says", () => {
  it("lists the copies here with the other servers that hold each", () => {
    expect(copiesHere(VIEW, CATALOG).map((copy) => [copy.entry.name, copy.others.map((other) => other.name)])).toEqual([
      ["Sales", ["office-2"]],
      ["Notes", []],
    ]);
  });

  it("puts every database one server holds at risk, here or elsewhere", () => {
    expect(atRisk(CATALOG).map((risky) => risky.name)).toEqual(["Notes", "Paging"]);
    expect(atRisk([entry("d-1", "Sales", ["a", "b"], "a")])).toEqual([]);
  });

  it("says what losing each other server would lose and leave without a home, leaving removed servers out", () => {
    const [office2, office3, ...rest] = exposures(VIEW, CATALOG);
    expect(rest).toEqual([]);
    expect(office2 === undefined ? undefined : exposureText(office2)).toBe('It is the home of the directory and "Rota".');
    expect(office3 === undefined ? undefined : exposureText(office3)).toBe('Only it holds "Paging"; it is the home of "Paging".');
    expect(exposureText({ server: server("e", "office-5"), onlyThere: [], homeOf: [], directoryHome: false })).toBeUndefined();
  });

  it("names databases in a sentence, and counts the rest past a few", () => {
    const names = (...list: string[]) => list.map((name) => ({ name }));
    expect(namesText([])).toBe("");
    expect(namesText(names("A"))).toBe('"A"');
    expect(namesText(names("A", "B"))).toBe('"A" and "B"');
    expect(namesText(names("A", "B", "C", "D"))).toBe('"A", "B", "C" and "D"');
    expect(namesText(names("A", "B", "C", "D", "E"))).toBe('"A", "B", "C" and 2 more');
  });
});
