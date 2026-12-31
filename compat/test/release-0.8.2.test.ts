// cromdb 0.8.2 (from npm) and the current build: they sync both ways, and an
// old file that was put back joins a 0.8.2 replica again on the current
// build. A third replica on 0.8.2 that can only reach the joined one refuses
// its new identity until it hears of it another way, or is upgraded.
// Only JSON text passes between replicas, as between processes.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import * as current from "cromdb";
import * as release082 from "cromdb-0.8.2";

type Current = current.Database;

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** target pulls everything from source: hello, then batches. */
async function pull(target: Current, source: Current): Promise<void> {
  await target.checkPeer(json(await source.syncHello()));
  for (;;) {
    const since = json(await target.syncPosition(source.instanceId));
    const result = await target.applyChanges(json(await source.exportChanges({ since })));
    if (!result.hasMore) return;
  }
}

async function both(x: Current, y: Current): Promise<void> {
  await pull(x, y);
  await pull(y, x);
}

const refusedWith = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

async function texts(db: Current): Promise<string[]> {
  const found: string[] = [];
  for await (const doc of await db.find()) found.push(String(doc.content["text"]));
  return found.sort();
}

let dir: string;
const closing: (() => void)[] = [];
before(() => {
  dir = mkdtempSync(join(tmpdir(), "cromdb-compat-082-"));
});
after(() => {
  for (const close of closing) close();
  rmSync(dir, { recursive: true, force: true });
});

/** Opens a file with the release or the current build; the two have the same methods here. */
async function open(build: typeof current | typeof release082, file: string, options: Record<string, unknown> = {}): Promise<{ db: Current; close: () => void }> {
  const { SqliteAdapter, Session } = build as typeof current;
  const adapter = SqliteAdapter.open(join(dir, file));
  let done = false;
  const close = () => {
    if (!done) adapter.close();
    done = true;
  };
  closing.push(close);
  return { db: await Session.withId("admin").openDatabase(adapter, options), close };
}

describe("0.8.2 and the current build", () => {
  it("sync both ways, before and after an upgrade in place", async () => {
    const a = await open(release082, "a1");
    const b = await open(current, "b1", { replicaOf: json(await a.db.registerReplica()) });
    await a.db.create({ text: "on 0.8.2" });
    await b.db.create({ text: "on the current build" });
    await both(a.db, b.db);
    const wanted = ["on 0.8.2", "on the current build"];
    assert.deepEqual([await texts(a.db), await texts(b.db)], [wanted, wanted]);
    a.close();
    const upgraded = await open(current, "a1");
    await upgraded.db.create({ text: "upgraded" });
    await both(b.db, upgraded.db);
    assert.deepEqual([await texts(upgraded.db), await texts(b.db)], [[...wanted, "upgraded"], [...wanted, "upgraded"]]);
  });

  it("an old file joins a 0.8.2 replica again, and one that can only reach the joined one refuses it until it is upgraded", async () => {
    // hub is in the middle: far, on 0.8.2, syncs only with it.
    const near = await open(release082, "near");
    let hub = await open(current, "hub", { replicaOf: json(await near.db.registerReplica()) });
    await both(hub.db, near.db);
    let far = await open(release082, "far", { replicaOf: json(await hub.db.registerReplica()) });
    await both(far.db, hub.db);
    await both(hub.db, near.db);
    hub.close();
    copyFileSync(join(dir, "hub"), join(dir, "hub.old"));

    hub = await open(current, "hub");
    await hub.db.create({ text: "lost" });
    const bookmark = json(await hub.db.bookmark());
    await both(near.db, hub.db);
    hub.close();
    copyFileSync(join(dir, "hub.old"), join(dir, "hub"));
    await assert.rejects(open(current, "hub", { bookmark }), refusedWith("REWIND_DETECTED"));
    hub = await open(current, "hub", { bookmark, adopt: true });
    await hub.db.create({ text: "on the old file" });
    await assert.rejects(both(near.db, hub.db));
    hub.close();

    // 0.8.2 gives the ticket.
    const ticket = json(await near.db.registerReplica());
    hub = await open(current, "hub", { replicaOf: ticket, adopt: true, peer: json(await near.db.syncHello()) });
    await both(hub.db, near.db);
    const wanted = ["lost", "on the old file"];
    assert.deepEqual([await texts(hub.db), await texts(near.db)], [wanted, wanted]);

    await assert.rejects(pull(far.db, hub.db));
    far.close();
    far = await open(current, "far");
    assert.equal(await far.db.introducePeer(json(await hub.db.syncHello())), true);
    await both(far.db, hub.db);
    assert.deepEqual(await texts(far.db), wanted);
  });
});
