// Joining: a storage takes the identity in a ticket and keeps what it holds.
// One behaviour at a time; the random programs are in join-engine.test.ts.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bookmark } from "../src/bookmark.js";
import type { Database } from "../src/database.js";
import { DAY_MS } from "../src/purge.js";
import type { SyncHello } from "../src/handshake.js";
import { Session } from "../src/session.js";
import type { ReplicaTicket } from "../src/ticket.js";
import { TestAdapter, expectCode } from "./helpers.js";

const alice = Session.withId("alice");
let time: number;
const now = (): Date => new Date((time += 1000));
let made: TestAdapter[];

beforeEach(() => {
  time = Date.parse("2026-03-01T00:00:00.000Z");
  made = [];
});
afterEach(() => {
  for (const adapter of made) adapter.close();
});

interface Replica {
  storage: TestAdapter;
  db: Database;
}

const memory = (): TestAdapter => {
  const adapter = new TestAdapter();
  made.push(adapter);
  return adapter;
};
const copyOf = (adapter: TestAdapter): TestAdapter => {
  const copy = adapter.rawCopy();
  made.push(copy);
  return copy;
};
const open = async (storage: TestAdapter, options: Parameters<Session["openDatabase"]>[1] = {}): Promise<Replica> => ({ storage, db: await alice.openDatabase(storage, { now, ...options }) });

/** The whole storage, to show nothing was written. */
const bytesOf = (adapter: TestAdapter): string => (adapter.inner as unknown as { db: { serialize(): Buffer } }).db.serialize().toString("base64");

type Content = { n: number };
const edit = async ({ db }: Replica, id: string, n: number): Promise<void> => {
  const doc = await db.get<Content>(id);
  if (doc === undefined) throw new Error("no such document");
  doc.content = { n };
  await doc.save();
};
const both = async (x: Replica, y: Replica): Promise<void> => {
  await x.db.pullFrom(y.db);
  await y.db.pullFrom(x.db);
};
/** Enough rounds for everything to reach everyone. */
const settle = async (...all: Replica[]): Promise<void> => {
  const rounds = 3;
  for (let round = 1; round <= rounds; round++) {
    for (const x of all) {
      for (const y of all) {
        if (x === y) continue;
        await both(x, y).catch((error: Error) => {
          // Until it has learned of a newcomer from the one that gave the ticket.
          if (round === rounds || !error.message.includes("does not know")) throw error;
        });
      }
    }
  }
};
/** Every version of every document, by document: what a person could see. */
const shows = async ({ db }: Replica): Promise<Record<string, number[]>> => {
  const out: Record<string, number[]> = {};
  for await (const doc of await db.find<Content>()) {
    const conflict = await doc.conflict();
    out[doc.id] = (conflict === undefined ? [doc.content.n] : conflict.versions.map((version) => version.document.content.n)).sort((a, b) => a - b);
  }
  return out;
};
const rows = ({ storage }: Replica): unknown => storage.allDocuments().sort((a, b) => (a.id < b.id ? -1 : 1));

/** Three replicas, ids documents on all of them, and a copy of the first one's storage taken then. */
async function group(count = 2): Promise<{ a: Replica; b: Replica; c: Replica; ids: string[]; old: TestAdapter }> {
  const a = await open(memory());
  const ids: string[] = [];
  for (let n = 0; n < count; n++) ids.push((await a.db.create({ n })).id);
  const b = await open(memory(), { replicaOf: await a.db.registerReplica({ name: "Beta" }) });
  const c = await open(memory(), { replicaOf: await a.db.registerReplica({ name: "Gamma" }) });
  await settle(a, b, c);
  return { a, b, c, ids, old: copyOf(a.storage) };
}

/** The old copy goes on under a new identity, as a server lets it. */
const goOn = (old: TestAdapter, bookmark: Bookmark): Promise<Replica> => open(old, { adopt: true, bookmark });
/** It joins with giver's ticket, checked against its hello. */
const join = async (file: Replica, giver: Replica): Promise<Replica> => open(file.storage, { adopt: true, replicaOf: await giver.db.registerReplica(), peer: await giver.db.syncHello() });

describe("an old copy that went on, joined", () => {
  it("Alpha at 12 with Beta, put back to 10, edited, Gamma behind: all three end the same, with every edit", async () => {
    const { a, b, c, ids, old } = await group();
    const [doc = "", other = ""] = ids;
    await edit(a, doc, 11);
    await edit(a, doc, 12);
    await b.db.pullFrom(a.db);
    // Gamma saw 11 at most: it is behind.
    await edit(c, other, 77);
    const back = await goOn(old, await a.db.bookmark());
    await edit(back, doc, 100);
    const { id: fresh } = await back.db.create({ n: 5 });
    await expectCode(b.db.pullFrom(back.db), "SYNC_MISMATCH");

    const alpha = await join(back, b);
    await settle(alpha, b, c);
    const everywhere = { [doc]: [12, 100], [other]: [77], [fresh]: [5] };
    for (const replica of [alpha, b, c]) expect(await shows(replica)).toEqual(everywhere);
    expect(rows(b)).toEqual(rows(alpha));
    expect(rows(c)).toEqual(rows(alpha));
    for (const { db } of [alpha, b, c]) expect((await db.syncState()).stale).toBe(false);

    // The identities it had are retired everywhere, by themselves.
    const statuses = Object.fromEntries((await c.db.replicas()).map((replica) => [replica.instanceId, replica.status]));
    expect(statuses).toEqual({ [a.db.instanceId]: "retired", [back.db.instanceId]: "retired", [alpha.db.instanceId]: "active", [b.db.instanceId]: "active", [c.db.instanceId]: "active" });
    // And it goes on as any replica does.
    await edit(alpha, other, 78);
    await settle(alpha, b, c);
    expect((await shows(c))[other]).toEqual([78]);
  });

  it("twenty edits on it, two on documents changed elsewhere: eighteen simply arrive, two are conflicts", async () => {
    const { a, b, c, ids, old } = await group(20);
    for (const id of ids.slice(0, 2)) await edit(a, id, 1000);
    await b.db.pullFrom(a.db);
    const back = await goOn(old, await a.db.bookmark());
    for (const [n, id] of ids.entries()) await edit(back, id, 100 + n);
    const alpha = await join(back, b);
    await settle(alpha, b, c);
    for (const replica of [alpha, b, c]) {
      expect(await shows(replica)).toEqual(Object.fromEntries(ids.map((id, n) => [id, n < 2 ? [100 + n, 1000] : [100 + n]])));
    }
  });

  it("two old copies of two replicas, each joining: both ways round", async () => {
    for (const first of ["a", "b"] as const) {
      const { a, b, c, ids, old } = await group();
      const oldB = copyOf(b.storage);
      const [doc = "", other = ""] = ids;
      await edit(a, doc, 11);
      await edit(b, other, 21);
      await settle(a, b, c);
      const backA = await goOn(old, await a.db.bookmark());
      const backB = await goOn(oldB, await b.db.bookmark());
      await edit(backA, doc, 100);
      await edit(backB, doc, 200);
      const [one, two] = first === "a" ? [await join(backA, c), await join(backB, c)] : [await join(backB, c), await join(backA, c)];
      await settle(one, c);
      await settle(c, two, one);
      for (const replica of [one, two, c]) expect(await shows(replica)).toEqual({ [doc]: [11, 100, 200], [other]: [21] });
      // One joined through the other, before that one joined: the same end. Its 200 was written over 11.
      const again = await group();
      await edit(again.a, again.ids[0] ?? "", 11);
      await settle(again.a, again.b, again.c);
      const x = await goOn(again.old, await again.a.db.bookmark());
      await edit(x, again.ids[0] ?? "", 100);
      const y = await goOn(copyOf(again.b.storage), { ...(await again.b.db.bookmark()), seq: again.b.storage.lastSeq() + 1 });
      await edit(y, again.ids[0] ?? "", 200);
      const x2 = await join(x, y);
      await settle(x2, y);
      const y2 = await join(y, again.c);
      await settle(y2, again.c);
      await settle(x2, y2, again.c);
      for (const replica of [x2, y2, again.c]) expect((await shows(replica))[again.ids[0] ?? ""]).toEqual([100, 200]);
    }
  });

  it("after a night's purge on it, joins, and no healthy replica goes stale", async () => {
    const { a, b, c, ids } = await group(3);
    const [doc = "", gone = ""] = ids;
    await (await a.db.get(gone))?.delete();
    await settle(a, b, c);
    const old = copyOf(a.storage);
    await edit(a, doc, 11);
    await b.db.pullFrom(a.db);
    time += 91 * DAY_MS;
    const back = await goOn(old, await a.db.bookmark());
    await edit(back, doc, 100);
    expect((await back.db.purge()).tombstones).toBe(1);
    const alpha = await join(back, b);
    await settle(alpha, b, c);
    for (const replica of [alpha, b, c]) {
      expect((await replica.db.syncState()).stale).toBe(false);
      expect((await shows(replica))[doc]).toEqual([11, 100]);
      expect(await replica.db.get(gone)).toBeUndefined();
    }
    await alpha.db.purge();
    await settle(alpha, b, c);
    expect((await b.db.syncState()).stale).toBe(false);
  });

  it("is a retired replica's way back too, with what only it had", async () => {
    const { a, b, c, ids } = await group();
    await edit(a, ids[0] ?? "", 50);
    await b.db.retireReplica(a.db.instanceId);
    await expectCode(b.db.pullFrom(a.db), "SYNC_MISMATCH");
    a.storage.setLocal("retired", JSON.stringify({ at: now().toISOString() }));
    const back = await open(a.storage);
    await expectCode(back.db.create({ n: 0 }), "READ_ONLY");
    const alpha = await join(back, b);
    await settle(alpha, b, c);
    for (const replica of [alpha, b, c]) expect((await shows(replica))[ids[0] ?? ""]).toEqual([50]);
    await alpha.db.create({ n: 1 });
  });

  it("with an empty storage, is a new replica, as without adopt", async () => {
    const { b, ids } = await group();
    const fresh = await join({ storage: memory(), db: b.db }, b);
    await fresh.db.pullFrom(b.db);
    expect(Object.keys(await shows(fresh)).sort()).toEqual([...ids].sort());
  });
});

describe("access lists, when a storage joins", () => {
  const readers = async ({ db }: Replica, ...add: string[]): Promise<void> => {
    const acl = await db.getAcl();
    acl.readers = [...acl.readers, ...add];
    await acl.save();
  };

  it("are the group's, and what the storage's had that differed is kept for an admin", async () => {
    const { a, b, c, old } = await group();
    await readers(a, "bob");
    await b.db.pullFrom(a.db);
    const back = await goOn(old, await a.db.bookmark());
    await readers(back, "carol");
    const alpha = await join(back, b);
    await settle(alpha, b, c);
    for (const { db } of [alpha, b, c]) expect((await db.getAcl()).readers).toEqual(["alice", "bob"]);
    const [difference, ...more] = await alpha.db.accessDifferences();
    expect(difference).toMatchObject({ why: "joined", from: back.db.instanceId, lists: { admins: ["alice"], readers: ["alice", "carol"] } });
    expect(more).toEqual([]);
    expect(await b.db.accessDifferences()).toEqual([]);
    // Saving the lists doesn't end it; an admin does.
    await readers(alpha, "dave");
    expect(await alpha.db.accessDifferences()).toHaveLength(1);
    await alpha.db.dismissAccessDifferences();
    expect(await alpha.db.accessDifferences()).toEqual([]);
  });

  it("only older ones are no news", async () => {
    const { a, b, old } = await group();
    await readers(a, "bob");
    await b.db.pullFrom(a.db);
    const alpha = await join(await goOn(old, await a.db.bookmark()), b);
    expect((await alpha.db.getAcl()).readers).toEqual(["alice", "bob"]);
    expect(await alpha.db.accessDifferences()).toEqual([]);
  });
});

describe("a storage that can't join is refused, and nothing is written", () => {
  /** Tries to join storage with giver's ticket: the code, that nothing changed, and that the ticket still makes a new replica. */
  async function refused(storage: TestAdapter, giver: Replica, code: string, options: { peer?: boolean; session?: Session; bookmark?: Bookmark; ticket?: ReplicaTicket } = {}): Promise<void> {
    const ticket = options.ticket ?? (await giver.db.registerReplica());
    const before = bytesOf(storage);
    const peer: SyncHello | undefined = options.peer === false ? undefined : await giver.db.syncHello();
    await expectCode(
      (options.session ?? alice).openDatabase(storage, { now, adopt: true, replicaOf: ticket, ...(peer === undefined ? {} : { peer }), ...(options.bookmark === undefined ? {} : { bookmark: options.bookmark }) }),
      code,
    );
    expect(bytesOf(storage)).toBe(before);
    if (options.ticket !== undefined) return;
    const fresh = await open(memory(), { replicaOf: ticket });
    await fresh.db.pullFrom(giver.db);
    expect(await shows(fresh)).toEqual(await shows(giver));
  }

  it("too old: the others purged what it may hold", async () => {
    const { a, b, c, ids, old } = await group();
    await (await a.db.get(ids[1] ?? ""))?.delete();
    await settle(a, b, c);
    const bookmark = await a.db.bookmark();
    time += 91 * DAY_MS;
    await a.db.purge();
    await b.db.purge();
    await settle(a, b);
    const back = await goOn(old, bookmark);
    await edit(back, ids[0] ?? "", 9);
    await refused(back.storage, b, "STALE_REPLICA");
    // Without the hello it joins, and the first pull says so, as to a replica that was away too long.
    const alpha = await open(back.storage, { adopt: true, replicaOf: await b.db.registerReplica() });
    await expectCode(b.db.pullFrom(alpha.db), "STALE_REPLICA");
    await expectCode(alpha.db.pullFrom(b.db), "STALE_REPLICA");
    expect([(await alpha.db.syncState()).stale, (await b.db.syncState()).stale]).toEqual([true, false]);
    expect(await b.db.get(ids[1] ?? "")).toBeUndefined();
  });

  it("it purged a deletion nobody else has: joining would make the others stale", async () => {
    const { a, b, ids, old } = await group();
    const back = await goOn(old, { ...(await a.db.bookmark()), seq: a.storage.lastSeq() + 1 });
    await (await back.db.get(ids[1] ?? ""))?.delete();
    time += 91 * DAY_MS;
    expect((await back.db.purge()).tombstones).toBe(1);
    await refused(back.storage, b, "STALE_REPLICA");
    await refused(back.storage, b, "STALE_REPLICA", { peer: false });
    expect((await b.db.syncState()).stale).toBe(false);
  });

  it("written to after it went back, before that was noticed; or found so by another replica", async () => {
    const { a, b, ids, old } = await group();
    const again = copyOf(old);
    await edit(a, ids[0] ?? "", 11);
    const forked = await open(old);
    await edit(forked, ids[0] ?? "", 90);
    await edit(forked, ids[0] ?? "", 91);
    const bookmark = await a.db.bookmark();
    await refused(copyOf(old), b, "REWIND_DETECTED", { bookmark });
    await refused((await goOn(copyOf(old), bookmark)).storage, b, "REWIND_DETECTED");
    await b.db.pullFrom(a.db);
    const seen = await open(again);
    await expectCode(seen.db.pullFrom(b.db), "REWIND_DETECTED");
    await refused(again, b, "REWIND_DETECTED");
  });

  it("a backup, another database, a ticket used before, someone who isn't an admin, and a hello of another replica", async () => {
    const { a, b, c, old } = await group();
    const backup = memory();
    await a.db.backup(backup);
    await refused(backup, b, "NOT_SUPPORTED");
    const elsewhere = await open(memory());
    await refused(old, elsewhere, "SYNC_MISMATCH");
    const ticket = await b.db.registerReplica();
    const alpha = await open(copyOf(old), { adopt: true, replicaOf: ticket });
    await refused(alpha.storage, b, "SYNC_MISMATCH", { ticket });
    await refused(old, b, "ACCESS_DENIED", { session: Session.withId("bob") });
    await expectCode(alice.openDatabase(copyOf(old), { now, adopt: true, replicaOf: await b.db.registerReplica(), peer: await c.db.syncHello() }), "SYNC_MISMATCH");
    // Without adopt, a storage that holds something isn't touched.
    const before = bytesOf(old);
    await expectCode(alice.openDatabase(old, { now, replicaOf: await b.db.registerReplica() }), "INVALID_DATABASE");
    expect(bytesOf(old)).toBe(before);
    await expect(alice.openDatabase(old, { peer: await b.db.syncHello() })).rejects.toThrow(TypeError);
    await expect(alice.openDatabase(old, { adopt: true, replicaName: "x" })).rejects.toThrow(TypeError);
  });

  it("is all or nothing: a stop at any write leaves the storage as it was", async () => {
    const { a, b, ids, old } = await group();
    await edit(a, ids[0] ?? "", 11);
    await b.db.pullFrom(a.db);
    const back = await goOn(old, await a.db.bookmark());
    await edit(back, ids[0] ?? "", 100);
    let stops = 0;
    for (let at = 1; ; at++) {
      const storage = copyOf(back.storage);
      const before = bytesOf(storage);
      let writes = 0;
      const setLocal = storage.setLocal.bind(storage);
      const putDocument = storage.putDocument.bind(storage);
      const count = (): void => {
        if (++writes === at) throw new Error("stopped");
      };
      storage.setLocal = (key, value) => (count(), setLocal(key, value));
      storage.putDocument = (row) => (count(), putDocument(row));
      const joined = await alice.openDatabase(storage, { now, adopt: true, replicaOf: await b.db.registerReplica(), peer: await b.db.syncHello() }).then(
        () => true,
        (error: Error) => {
          expect(error.message).toBe("stopped");
          return false;
        },
      );
      if (joined) break;
      stops++;
      expect(bytesOf(storage)).toBe(before);
    }
    expect(stops).toBeGreaterThan(5);
  });

  it("a bookmark from before it joined still opens it: a stop before the new one is kept", async () => {
    const { a, b, old } = await group();
    const back = await goOn(old, { ...(await a.db.bookmark()), seq: a.storage.lastSeq() + 1 });
    const early = await back.db.bookmark();
    const alpha = await join(back, b);
    expect((await open(alpha.storage, { bookmark: early })).db.instanceId).toBe(alpha.db.instanceId);
  });
});

describe("a replica nobody but itself can introduce", () => {
  it("is taken in when the caller vouches for it, if a known replica's ticket made it", async () => {
    const hub = await open(memory());
    const b = await open(memory(), { replicaOf: await hub.db.registerReplica() });
    const c = await open(memory(), { replicaOf: await hub.db.registerReplica() });
    for (const one of [b, c]) await both(one, hub);
    // The hub gets a new identity from b; c syncs with the hub alone.
    const again = await open(memory(), { replicaOf: await b.db.registerReplica() });
    await again.db.pullFrom(b.db);
    await again.db.create({ n: 1 });
    await expectCode(c.db.pullFrom(again.db), "SYNC_MISMATCH");
    const hello = await again.db.syncHello();
    expect(await c.db.introducePeer(hello)).toBe(true);
    expect(await c.db.introducePeer(hello)).toBe(false);
    await both(c, again);
    expect(c.storage.liveDocuments()).toHaveLength(1);
  });

  it("not one that wrote its registration itself, is retired here, comes with a changed one, or sends none", async () => {
    const hub = await open(memory());
    const b = await open(memory(), { replicaOf: await hub.db.registerReplica() });
    await both(b, hub);
    const backup = memory();
    await b.db.backup(backup);
    const adopted = await open(backup, { adopt: true });
    expect(await hub.db.introducePeer(await adopted.db.syncHello())).toBe(false);
    const fresh = await open(memory(), { replicaOf: await b.db.registerReplica() });
    const hello = (await fresh.db.syncHello()) as SyncHello & { registration: Record<string, unknown> };
    const { registration: _none, ...bare } = hello;
    expect(await hub.db.introducePeer(bare)).toBe(false);
    // One another replica made, for someone else.
    expect(await hub.db.introducePeer({ ...hello, registration: (await b.db.syncHello()).registration })).toBe(false);
    await expectCode(hub.db.introducePeer({ ...hello, registration: { ...hello.registration, extra: 1 } }), "INVALID_BATCH");
    await hub.db.pullFrom(b.db);
    await hub.db.retireReplica(fresh.db.instanceId);
    expect(await hub.db.introducePeer(hello)).toBe(false);
    await expectCode(Session.withId("bob").openDatabase(hub.storage, { now }).then((db) => db.introducePeer(hello)), "ACCESS_DENIED");
  });

  it("not one that a replica unknown here wrote, or one that is retired here, and nothing is written", async () => {
    const hub = await open(memory());
    const b = await open(memory(), { replicaOf: await hub.db.registerReplica() });
    const c = await open(memory(), { replicaOf: await hub.db.registerReplica() });
    for (const one of [b, c]) await both(one, hub);
    // The hub never hears of d, whose ticket made e.
    const d = await open(memory(), { replicaOf: await b.db.registerReplica() });
    const e = await open(memory(), { replicaOf: await d.db.registerReplica() });
    const f = await open(memory(), { replicaOf: await c.db.registerReplica() });
    await hub.db.retireReplica(c.db.instanceId);
    const before = bytesOf(hub.storage);
    for (const one of [e, f]) {
      const hello = await one.db.syncHello();
      expect(await hub.db.introducePeer(hello)).toBe(false);
      await expectCode(hub.db.checkPeer(hello), "SYNC_MISMATCH");
    }
    expect(bytesOf(hub.storage)).toBe(before);
  });
});
