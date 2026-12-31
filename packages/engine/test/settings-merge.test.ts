// Settings and registrations whose rows differ while their clocks are equal.
// Engines before 0.8.2 kept the row already stored when an equal clock
// arrived, so replicas that merged the same concurrent settings in
// different orders could hold different settings for good. Now such rows
// merge, and each replica sends its settings row once more when this
// engine first opens it, so replicas that already differ settle.

import { describe, expect, it } from "vitest";
import { canonicalize } from "../src/canonical.js";
import type { Database } from "../src/database.js";
import type { DocumentEnvelope } from "../src/envelope.js";
import { replicatedChange } from "../src/replication.js";
import { Session } from "../src/session.js";
import { registrationDocId, settingsDocId } from "../src/system-docs.js";
import { TestAdapter, expectCode } from "./helpers.js";

const SETTINGS_RESENT_KEY = "settingsResent";
const admin = Session.withId("admin");

interface Setup {
  readonly adapters: TestAdapter[];
  readonly dbs: Database[];
  readonly databaseId: string;
}

/** Four replicas of a level-4 database, each knowing the others. */
async function four(): Promise<Setup> {
  const adapters = [new TestAdapter(), new TestAdapter(), new TestAdapter(), new TestAdapter()];
  const a = await admin.openDatabase(adapters[0] as TestAdapter);
  await a.saveSettings({ purgeAfterDays: 30 });
  const dbs: Database[] = [a];
  for (const adapter of adapters.slice(1)) {
    await a.createReplica(adapter);
    dbs.push(await admin.openDatabase(adapter));
  }
  for (const db of dbs.slice(1)) await db.pullFrom(a);
  for (const db of dbs.slice(1)) await a.pullFrom(db);
  const setup = { adapters, dbs, databaseId: a.databaseId };
  await settle(setup);
  return setup;
}

/** Every replica pulls from every other, rounds times. */
async function rounds({ dbs }: Setup, count: number): Promise<void> {
  for (let round = 0; round < count; round++) {
    for (const y of dbs) for (const x of dbs) if (x !== y) await y.pullFrom(x);
  }
}

const row = (adapter: TestAdapter, id: string): string => canonicalize(adapter.getDocument(id) as DocumentEnvelope);
const entries = ({ adapters }: Setup): number => adapters.reduce((total, adapter) => total + adapter.lastSeq(), 0);
const days = async ({ dbs }: Setup): Promise<number[]> => Promise.all(dbs.map(async (db) => (await db.getSettings()).purgeAfterDays));

/** Rounds until no replica adds a change entry: the exchange stops. Fails if it hasn't after ten. */
async function settle(setup: Setup): Promise<void> {
  for (let round = 0; round < 10; round++) {
    const before = entries(setup);
    await rounds(setup, 1);
    if (entries(setup) === before) {
      return;
    }
  }
  throw new Error("the replicas kept adding change entries");
}

/**
 * Puts a different purgeAfterDays in the settings row of each replica in
 * which, with the clock unchanged and no change entry, as an earlier engine
 * could leave it, and clears the mark that the row was sent again, as on a
 * replica that this engine hasn't opened yet.
 */
function disagree(setup: Setup, values: ReadonlyMap<number, number>): void {
  const id = settingsDocId(setup.databaseId);
  for (const [r, purgeAfterDays] of values) {
    const adapter = setup.adapters[r] as TestAdapter;
    const stored = adapter.getDocument(id) as DocumentEnvelope;
    adapter.inner.putDocument({ ...stored, content: { purgeAfterDays } });
  }
  for (const adapter of setup.adapters) adapter.setLocal(SETTINGS_RESENT_KEY, "");
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

describe("concurrent settings", () => {
  it("end the same on every replica, whatever order they arrived in, and the exchange stops", async () => {
    // a saves 10; b, from a's version, lowers it to 5; c, having neither,
    // saves 3. d gets b's, then c's; c gets a's, then b's. Before 0.8.2, d
    // ended with 5 and the others with 10, all with the same clock.
    const setup = await four();
    const [a, b, c, d] = setup.dbs as [Database, Database, Database, Database];
    await a.saveSettings({ purgeAfterDays: 10 });
    await b.pullFrom(a);
    await b.saveSettings({ purgeAfterDays: 5 });
    await c.saveSettings({ purgeAfterDays: 3 });
    await d.pullFrom(b);
    await d.pullFrom(c);
    await c.pullFrom(a);
    await c.pullFrom(b);
    await settle(setup);
    expect(await days(setup)).toEqual([10, 10, 10, 10]);
    const id = settingsDocId(setup.databaseId);
    expect(new Set(setup.adapters.map((adapter) => row(adapter, id))).size).toBe(1);
    for (const db of setup.dbs) expect(await db.syncState()).toMatchObject({ stale: false, rewound: false });
    // Saving again sets it on every replica.
    await d.saveSettings({ purgeAfterDays: 5 });
    await settle(setup);
    expect(await days(setup)).toEqual([5, 5, 5, 5]);
  });

  it("that replicas already hold differently settle once this engine opens them, in any order", async () => {
    for (const order of permutations([0, 1, 2, 3])) {
      const setup = await four();
      disagree(setup, new Map([[1, 40], [3, 50]]));
      // Nothing travels before: no replica has a new entry for the row.
      await rounds(setup, 2);
      expect(await days(setup)).toEqual([30, 40, 30, 50]);
      const dbs = setup.dbs;
      for (const r of order) {
        dbs[r] = await admin.openDatabase(setup.adapters[r] as TestAdapter);
        await settle(setup);
      }
      expect(await days(setup)).toEqual([50, 50, 50, 50]);
      const id = settingsDocId(setup.databaseId);
      expect(new Set(setup.adapters.map((adapter) => row(adapter, id))).size).toBe(1);
      for (const adapter of setup.adapters) adapter.close();
    }
  });

  it("are sent again once per replica, and again only if opening was interrupted", async () => {
    const setup = await four();
    const adapter = setup.adapters[1] as TestAdapter;
    adapter.setLocal(SETTINGS_RESENT_KEY, "");
    const before = adapter.lastSeq();
    adapter.failSetLocal = true;
    await expect(admin.openDatabase(adapter)).rejects.toThrow();
    expect(adapter.lastSeq()).toBe(before);
    adapter.failSetLocal = false;
    await admin.openDatabase(adapter);
    expect(adapter.lastSeq()).toBe(before + 1);
    expect(adapter.inner.changeAt(before + 1)).toMatchObject({ docId: settingsDocId(setup.databaseId) });
    await admin.openDatabase(adapter);
    expect(adapter.lastSeq()).toBe(before + 1);
  });

  it("aren't sent again by a backup, a rewound, a retired or a stale replica", async () => {
    const setup = await four();
    const [a, b, c, d] = setup.dbs as [Database, Database, Database, Database];
    const [aAdapter, bAdapter, cAdapter, dAdapter] = setup.adapters as [TestAdapter, TestAdapter, TestAdapter, TestAdapter];
    const reopenWritesNothing = async (adapter: TestAdapter) => {
      adapter.setLocal(SETTINGS_RESENT_KEY, "");
      const before = adapter.lastSeq();
      await admin.openDatabase(adapter);
      expect(adapter.lastSeq()).toBe(before);
    };
    // A backup.
    const backup = new TestAdapter();
    await b.backup(backup);
    await reopenWritesNothing(backup);
    // A replica restored from an old file, caught at its first pull.
    const old = aAdapter.rawCopy();
    await a.create({ n: 1 });
    await b.pullFrom(a);
    const restored = await admin.openDatabase(old);
    await expectCode(restored.pullFrom(b), "REWIND_DETECTED");
    await reopenWritesNothing(old);
    // A retired replica.
    await a.retireReplica(c.instanceId);
    await expectCode(c.pullFrom(a), "REPLICA_RETIRED").catch(() => undefined);
    expect(await c.syncState()).toMatchObject({ retired: true });
    await reopenWritesNothing(cAdapter);
    // A stale one: it sends the row once it opens after it isn't stale.
    dAdapter.setLocal("stale", JSON.stringify({ source: a.instanceId, required: {}, at: new Date().toISOString() }));
    await reopenWritesNothing(dAdapter);
    expect(dAdapter.getLocal(SETTINGS_RESENT_KEY)).toBe("");
    dAdapter.setLocal("stale", "");
    const before = dAdapter.lastSeq();
    await admin.openDatabase(dAdapter);
    expect(dAdapter.lastSeq()).toBe(before + 1);
    void d;
    for (const adapter of [backup, old]) adapter.close();
  });
});

describe("rows with equal clocks that differ", () => {
  it("don't fool rewind detection: a replica restored from before them is caught once the replica has written since", async () => {
    // d's row said 20 (it takes the others' merged row, a write of its own),
    // or 50 (its row wins, so it writes nothing for the settings, but then
    // saves a document).
    for (const dDays of [20, 50]) {
      const setup = await four();
      disagree(setup, new Map([[1, 40], [3, dDays]]));
      const oldD = (setup.adapters[3] as TestAdapter).rawCopy();
      for (const [r, adapter] of setup.adapters.entries()) setup.dbs[r] = await admin.openDatabase(adapter);
      await settle(setup);
      expect(await days(setup)).toEqual(Array(4).fill(Math.max(40, dDays)));
      for (const db of setup.dbs) expect(await db.syncState()).toMatchObject({ rewound: false, stale: false });
      if (dDays === 50) {
        await (setup.dbs[3] as Database).create({ n: 1 });
        await settle(setup);
      }
      // Opening the old file sends its row again too, the same entry d made
      // first; what d wrote after that it doesn't have.
      const restored = await admin.openDatabase(oldD);
      await expectCode(restored.pullFrom(setup.dbs[0] as Database), "REWIND_DETECTED");
      oldD.close();
      for (const adapter of setup.adapters) adapter.close();
    }
  });

  it("merge for a registration whose rows differ only in their stamps", async () => {
    const setup = await four();
    const [, b, c] = setup.dbs as [Database, Database, Database, Database];
    const id = registrationDocId(setup.databaseId, c.instanceId);
    const bAdapter = setup.adapters[1] as TestAdapter;
    const stored = bAdapter.getDocument(id) as DocumentEnvelope;
    // b holds c's registration with the same clock and content and a later time, as a merge on b could have left it.
    const later = { ...stored, updatedAt: "2999-01-01T00:00:00.000Z" };
    bAdapter.inner.putDocument(later);
    bAdapter.inner.appendChange(replicatedChange(later));
    void b;
    await settle(setup);
    expect(new Set(setup.adapters.map((adapter) => row(adapter, id))).size).toBe(1);
    expect((setup.adapters[0] as TestAdapter).getDocument(id)?.updatedAt).toBe("2999-01-01T00:00:00.000Z");
  });
  it("merge the same way whichever row is stored, so the exchange stops even when only a name differs", async () => {
    const setup = await four();
    const c = setup.dbs[2] as Database;
    const id = registrationDocId(setup.databaseId, c.instanceId);
    const bAdapter = setup.adapters[1] as TestAdapter;
    const stored = bAdapter.getDocument(id) as DocumentEnvelope;
    // Same clock, same stamps, another name: the stamps can't decide.
    const renamed = { ...stored, content: { ...stored.content, name: "renamed" } };
    bAdapter.inner.putDocument(renamed);
    bAdapter.inner.appendChange(replicatedChange(renamed));
    await settle(setup);
    expect(new Set(setup.adapters.map((adapter) => row(adapter, id))).size).toBe(1);
  });
});
