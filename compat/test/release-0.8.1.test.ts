// cromdb 0.8.1 (from npm) and the current build, with settings that 0.8.1
// leaves different on different replicas. When concurrent settings are
// merged in different orders, 0.8.1 can end with the same clock and a
// different purgeAfterDays on different replicas, and keeps it so for good.
// The current build merges such rows and sends its settings row once more
// when it first opens a replica, so replicas upgraded one at a time, in any
// order, settle, with no refusals and no endless exchange of entries.
// Only JSON text passes between replicas, as between processes.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import * as current from "cromdb";
import * as release081 from "cromdb-0.8.1";

interface Replica {
  readonly instanceId: string;
  syncPosition(sourceInstanceId: string): Promise<number>;
  syncHello(): Promise<unknown>;
  checkPeer(hello: never): Promise<unknown>;
  exportChanges(options: { since: number }): Promise<unknown>;
  applyChanges(batch: unknown): Promise<{ applied: number; hasMore: boolean }>;
  getSettings(): Promise<{ purgeAfterDays: number }>;
  saveSettings(settings: { purgeAfterDays: number }): Promise<void>;
}

interface Open {
  readonly db: Replica;
  close(): void;
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** target pulls everything from source: hello, then batches. */
async function pull(target: Replica, source: Replica): Promise<void> {
  await target.checkPeer(json(await source.syncHello()) as never);
  for (;;) {
    const since = json(await target.syncPosition(source.instanceId));
    const result = await target.applyChanges(json(await source.exportChanges({ since })));
    if (!result.hasMore) {
      return;
    }
  }
}

/** The number of change entries every replica has made, from their hellos. */
async function entries(replicas: readonly Open[]): Promise<number> {
  let total = 0;
  for (const { db } of replicas) total += (json(await db.syncHello()) as { lastSeq: number }).lastSeq;
  return total;
}

/** Every replica pulls from every other until none adds an entry. Fails if that takes more than ten rounds. */
async function settle(replicas: readonly Open[]): Promise<void> {
  for (let round = 0; round < 10; round++) {
    const before = await entries(replicas);
    for (const { db: y } of replicas) for (const { db: x } of replicas) if (x !== y) await pull(y, x);
    if ((await entries(replicas)) === before) return;
  }
  assert.fail("the replicas kept adding change entries");
}

const days = async (replicas: readonly Open[]): Promise<number[]> => Promise.all(replicas.map(async ({ db }) => (await db.getSettings()).purgeAfterDays));

async function open081(file: string): Promise<Open> {
  const adapter = release081.SqliteAdapter.open(file);
  const db = await release081.Session.withId("admin").openDatabase(adapter);
  return { db: db as unknown as Replica, close: () => adapter.close() };
}

async function openCurrent(file: string): Promise<Open> {
  const adapter = current.SqliteAdapter.open(file);
  const db = await current.Session.withId("admin").openDatabase(adapter);
  return { db: db as unknown as Replica, close: () => adapter.close() };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) => permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]));
}

let dir: string;
let seeds: string[];
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "cromdb-compat-081-"));
  // Four replicas on 0.8.1, in files. a saves 10; b, from a's version,
  // lowers it to 5; c, having neither, saves 3. d gets b's, then c's; c
  // gets a's, then b's.
  seeds = ["a", "b", "c", "d"].map((name) => join(dir, `seed-${name}.cromdb`));
  const founderAdapter = release081.SqliteAdapter.open(seeds[0] as string);
  const founder = await release081.Session.withId("admin").openDatabase(founderAdapter);
  await founder.saveSettings({ purgeAfterDays: 30 });
  for (const file of seeds.slice(1)) {
    const adapter = release081.SqliteAdapter.open(file);
    await founder.createReplica(adapter);
    adapter.close();
  }
  founderAdapter.close();
  const replicas = await Promise.all(seeds.map(open081));
  await settle(replicas);
  const [a, b, c, d] = replicas.map(({ db }) => db) as [Replica, Replica, Replica, Replica];
  await a.saveSettings({ purgeAfterDays: 10 });
  await pull(b, a);
  await b.saveSettings({ purgeAfterDays: 5 });
  await c.saveSettings({ purgeAfterDays: 3 });
  await pull(d, b);
  await pull(d, c);
  await pull(c, a);
  await pull(c, b);
  await settle(replicas);
  for (const replica of replicas) replica.close();
});
after(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("0.8.1 and the current build, with settings 0.8.1 left different", () => {
  it("0.8.1 leaves them different for good", async () => {
    const replicas = await Promise.all(seeds.map(open081));
    assert.deepEqual(await days(replicas), [10, 10, 10, 5]);
    await settle(replicas);
    assert.deepEqual(await days(replicas), [10, 10, 10, 5]);
    for (const replica of replicas) replica.close();
  });

  it("settle when the replicas are upgraded one at a time, in any order, with no refusals and no endless exchange", async () => {
    for (const [index, order] of permutations([0, 1, 2, 3]).entries()) {
      const files = seeds.map((seed, r) => {
        const file = join(dir, `run-${index}-${r}.cromdb`);
        copyFileSync(seed, file);
        return file;
      });
      const replicas = await Promise.all(files.map(open081));
      const upgraded: number[] = [];
      for (const r of order) {
        replicas[r]?.close();
        replicas[r] = await openCurrent(files[r] as string);
        upgraded.push(r);
        // Every pair syncs, 0.8.1 and the current build alike, until no
        // replica adds an entry; a refusal would throw here.
        await settle(replicas);
        // The upgraded replicas agree among themselves.
        const now = await days(replicas);
        assert.equal(new Set(upgraded.map((u) => now[u])).size, 1, `order ${order.join("")}, upgraded ${upgraded.join("")}: ${now.join(",")}`);
      }
      assert.deepEqual(await days(replicas), [10, 10, 10, 10], `order ${order.join("")}`);
      // Saving again sets it everywhere.
      await replicas[3]?.db.saveSettings({ purgeAfterDays: 5 });
      await settle(replicas);
      assert.deepEqual(await days(replicas), [5, 5, 5, 5]);
      for (const replica of replicas) replica.close();
    }
  });

  it("a fixed replica beside 0.8.1 ones exchanges no more entries once synced", async () => {
    const files = seeds.map((seed, r) => {
      const file = join(dir, `beside-${r}.cromdb`);
      copyFileSync(seed, file);
      return file;
    });
    const replicas = await Promise.all(files.map((file, r) => (r === 3 ? openCurrent(file) : open081(file))));
    await settle(replicas);
    // d sends its row again, which 0.8.1 skips, as it has the same clock; the
    // 0.8.1 replicas have nothing new to send. Each keeps its own until the
    // others are upgraded or someone saves.
    assert.deepEqual(await days(replicas), [10, 10, 10, 5]);
    const total = await entries(replicas);
    await settle(replicas);
    assert.equal(await entries(replicas), total);
    for (const replica of replicas) replica.close();
  });
});
