// Backup sets on disk: their names keep the order the runs started in, and
// pruning keeps the newest backupKeep sets and the ones kept for a
// read-only database.

import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareSetNames, freeName, listSets, MANIFEST_FILE, MANIFEST_FORMAT, MANIFEST_KIND, PARTIAL, protectedSets, prune, type Manifest } from "../src/backups/sets.js";
import { tempDir } from "./helpers.js";

let dir: ReturnType<typeof tempDir>;
afterEach(() => {
  dir.remove();
});

/** A finished set in the folder holding these databases. */
function makeSet(name: string, databaseIds: readonly string[]): void {
  const folder = dir.join(name);
  mkdirSync(folder);
  const manifest: Manifest = {
    format: MANIFEST_FORMAT,
    kind: MANIFEST_KIND,
    name,
    trigger: "scheduled",
    serverId: "s",
    deploymentId: "d",
    serverName: "office-1",
    versions: { server: "0.5.0", driver: "0.4.0", engine: "0.8.1" },
    startedAt: "2026-11-28T03:00:00.000Z",
    finishedAt: "2026-11-28T03:00:01.000Z",
    files: databaseIds.map((databaseId) => ({ role: "database", path: `databases/${databaseId}.cromdb`, databaseId, instanceId: "i", name: databaseId, file: `${databaseId}.cromdb`, bytes: 1, sha256: "x" })),
    skipped: [],
  };
  writeFileSync(join(folder, MANIFEST_FILE), JSON.stringify(manifest));
}

describe("set names", () => {
  it("come after every set from the same second, even one removed since", () => {
    dir = tempDir();
    const at = new Date("2026-11-28T03:00:00.000Z");
    expect(freeName(dir.path, at)).toBe("2026-11-28T03-00-00Z");
    makeSet("2026-11-28T03-00-00Z", []);
    makeSet("2026-11-28T03-00-00Z-4", []);
    mkdirSync(dir.join(`2026-11-28T03-00-00Z-9${PARTIAL}`));
    expect(freeName(dir.path, at)).toBe("2026-11-28T03-00-00Z-10");
    expect(freeName(dir.path, new Date("2026-11-28T03:00:01.000Z"))).toBe("2026-11-28T03-00-01Z");
  });

  it("are ordered by the time, then the number after it", () => {
    const names = ["2026-11-28T03-00-00Z-10", "2026-11-28T03-00-01Z", "2026-11-28T03-00-00Z-9", "2026-11-28T03-00-00Z", "2026-11-28T03-00-00Z-2"];
    expect([...names].sort(compareSetNames)).toEqual(["2026-11-28T03-00-00Z", "2026-11-28T03-00-00Z-2", "2026-11-28T03-00-00Z-9", "2026-11-28T03-00-00Z-10", "2026-11-28T03-00-01Z"]);
    dir = tempDir();
    for (const name of names) makeSet(name, []);
    expect(listSets(dir.path).map((set) => set.name)).toEqual([...names].sort(compareSetNames));
  });
});

describe("pruning", () => {
  const names = ["2026-11-21T03-00-00Z", "2026-11-22T03-00-00Z", "2026-11-23T03-00-00Z", "2026-11-24T03-00-00Z", "2026-11-25T03-00-00Z", "2026-11-26T03-00-00Z"];

  it("keeps the sets that hold the newest backupKeep backups of a read-only database, and removes the other old ones", () => {
    dir = tempDir();
    // "paging" went read-only after the third set; "sales" is in every set.
    names.forEach((name, n) => makeSet(name, n < 3 ? ["paging", "sales"] : ["sales"]));
    const kept = protectedSets(dir.path, ["paging"], 2);
    expect([...kept]).toEqual([
      [names[2], ["paging"]],
      [names[1], ["paging"]],
    ]);
    expect(prune(dir.path, 2, new Set(kept.keys()))).toEqual([names[0], names[3]]);
    expect(readdirSync(dir.path).sort()).toEqual([names[1], names[2], names[4], names[5]]);
  });

  it("keeps fewer when fewer sets hold it, and nothing extra for no read-only database", () => {
    dir = tempDir();
    names.forEach((name, n) => makeSet(name, n === 0 ? ["paging"] : []));
    expect([...protectedSets(dir.path, ["paging"], 3)]).toEqual([[names[0], ["paging"]]]);
    expect(protectedSets(dir.path, [], 3).size).toBe(0);
    expect(prune(dir.path, 3)).toEqual(names.slice(0, 3));
  });

  it("names every read-only database a set is kept for", () => {
    dir = tempDir();
    names.forEach((name) => makeSet(name, ["a", "b"]));
    expect(protectedSets(dir.path, ["a", "b"], 1).get(names[5] ?? "")).toEqual(["a", "b"]);
  });
});
