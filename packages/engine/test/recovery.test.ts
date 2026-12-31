// Recovery, one behaviour at a time: retirement, rewinds caught at hello,
// backups and adoption, recovering suspects, and storage space. The
// randomized checks against the reference model are in recovery-model.test.ts
// and recovery-engine.test.ts.

import BetterSqlite from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../src/database.js";
import { parseHello } from "../src/handshake.js";
import { DAY_MS, HOUR_MS } from "../src/purge.js";
import { Session } from "../src/session.js";
import type { StorageAdapter } from "../src/storage/adapter.js";
import { SqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { registrationDocId } from "../src/system-docs.js";
import { TestAdapter, expectCode } from "./helpers.js";

const alice = Session.withId("alice");
const bob = Session.withId("bob");
const START = Date.parse("2026-03-01T00:00:00.000Z");

let adapters: StorageAdapter[];
let time: number;
const now = (): Date => new Date(time);
let directory: string;

beforeEach(() => {
  adapters = [];
  time = START;
  directory = mkdtempSync(join(tmpdir(), "cromdb-recovery-"));
});

afterEach(() => {
  for (const adapter of adapters) {
    try {
      adapter.close();
    } catch {
      // Already closed.
    }
  }
  rmSync(directory, { recursive: true, force: true });
});

function memory(): TestAdapter {
  const adapter = new TestAdapter();
  adapters.push(adapter);
  return adapter;
}

function file(name: string): SqliteAdapter {
  const adapter = SqliteAdapter.open(join(directory, name));
  adapters.push(adapter);
  return adapter;
}

function track<T extends StorageAdapter>(adapter: T): T {
  adapters.push(adapter);
  return adapter;
}

function hours(n: number): void {
  time += n * HOUR_MS;
}

async function open(adapter: StorageAdapter, options: { adopt?: boolean } = {}): Promise<Database> {
  return alice.openDatabase(adapter, { now, ...options });
}

/** a, with b made from a's ticket and pulled up to date; both opened by alice. */
async function pair(): Promise<{ a: Database; b: Database; aAdapter: TestAdapter; bAdapter: TestAdapter }> {
  const aAdapter = memory();
  const a = await open(aAdapter);
  const ticket = await a.registerReplica({ name: "b" });
  const bAdapter = memory();
  const b = await alice.openDatabase(bAdapter, { now, replicaOf: ticket });
  await b.pullFrom(a);
  await a.pullFrom(b);
  return { a, b, aAdapter, bAdapter };
}

/** A new replica of a's database, from a ticket, pulled from a. */
async function fromTicket(a: Database): Promise<{ db: Database; adapter: TestAdapter }> {
  const adapter = memory();
  const db = await alice.openDatabase(adapter, { now, replicaOf: await a.registerReplica() });
  await db.pullFrom(a);
  return { db, adapter };
}

describe("rewinds caught at hello", () => {
  it("marks a replica restored from an old file rewound at its first pull, for good", async () => {
    const { a, b, aAdapter } = await pair();
    const old = track(aAdapter.rawCopy());
    hours(1);
    await a.create({ n: 1 });
    await b.pullFrom(a);
    const restored = await open(old);
    expect(restored.instanceId).toBe(a.instanceId);

    const error = await expectCode(restored.pullFrom(b), "REWIND_DETECTED");
    expect(error.message).toContain("restored from an old file, or copied");
    expect(await restored.syncState()).toMatchObject({ rewound: true, retired: false });
    await expectCode(restored.create({ n: 2 }), "READ_ONLY");
    await expectCode(restored.syncHello(), "REWIND_DETECTED");
    await expectCode(restored.exportChanges(), "REWIND_DETECTED");
    // Reopened, it is still rewound, and opening it wrote nothing.
    const lastSeq = old.lastSeq();
    const again = await open(old);
    expect(old.lastSeq()).toBe(lastSeq);
    await expectCode(again.create({ n: 3 }), "READ_ONLY");
  });

  it("refuses a peer restored from an old file, and records nothing about it", async () => {
    const { a, b, aAdapter } = await pair();
    const old = track(aAdapter.rawCopy());
    hours(1);
    await a.create({ n: 1 });
    await b.pullFrom(a);
    const restored = await open(old);
    const error = await expectCode(b.pullFrom(restored), "REWIND_DETECTED");
    expect(error.message).toContain("likely restored or copied from an old file");
    expect(await b.syncState()).toMatchObject({ rewound: false });
  });

  it("still catches it after the restored replica pulled from replicas that knew nothing, thanks to the tip", async () => {
    // c never sees a's later writes; b does. The restored a pulls from c
    // first, which adds entries to its log, and only then from b.
    const { a, b, aAdapter } = await pair();
    const { db: c } = await fromTicket(a);
    await a.pullFrom(c);
    await b.pullFrom(a);
    const old = track(aAdapter.rawCopy());
    hours(1);
    await a.create({ n: 1 });
    await b.pullFrom(a);
    // c writes a lot, so the restored a's log grows past where b knew it.
    for (let n = 0; n < 20; n++) {
      await c.create({ c: n });
    }
    const restored = await open(old);
    await restored.pullFrom(c);
    expect(old.lastSeq()).toBeGreaterThan(aAdapter.lastSeq());
    await expectCode(restored.pullFrom(b), "REWIND_DETECTED");
    expect(await restored.syncState()).toMatchObject({ rewound: true });
  });

  it("catches a restored replica that wrote past where it was before it pulled, by the entry its peer saw", async () => {
    const { a, b, aAdapter } = await pair();
    const doc = await a.create({ n: 1 });
    await b.pullFrom(a);
    const old = track(aAdapter.rawCopy());
    hours(1);
    const onA = (await a.get<{ n: number }>(doc.id)) as NonNullable<Awaited<ReturnType<Database["get"]>>>;
    onA.content = { n: 2 };
    await onA.save();
    await b.pullFrom(a);
    const restored = await open(old);
    for (const n of [3, 4]) {
      hours(1);
      const loaded = (await restored.get<{ n: number }>(doc.id)) as NonNullable<Awaited<ReturnType<Database["get"]>>>;
      loaded.content = { n };
      await loaded.save();
    }
    expect(old.lastSeq()).toBeGreaterThan(aAdapter.lastSeq() - 1);
    await expectCode(restored.pullFrom(b), "REWIND_DETECTED");
    expect(await restored.syncState()).toMatchObject({ rewound: true });
  });

  it("catches a restored replica that wrote as many entries as it lost, when others pull from it first", async () => {
    const { a, b, aAdapter } = await pair();
    await b.pullFrom(a);
    const old = track(aAdapter.rawCopy());
    hours(1);
    await b.create({ from: "b" });
    await a.pullFrom(b);
    await b.pullFrom(a);
    const restored = await open(old);
    hours(1);
    await restored.create({ from: "the restored replica" });
    expect(old.lastSeq()).toBe(aAdapter.lastSeq());
    // b sees a different newest entry at a position it saw before.
    await expectCode(b.pullFrom(restored), "REWIND_DETECTED");
    // b kept the tip it saw first, so the replica finds out at its next pull.
    await expectCode(restored.pullFrom(b), "REWIND_DETECTED");
    expect(await restored.syncState()).toMatchObject({ rewound: true });
  });

  it("catches a restored replica from a hello without tips, as 0.7.0 sends, by how far the peer knows its log", async () => {
    const { a, b, aAdapter } = await pair();
    const old = track(aAdapter.rawCopy());
    hours(1);
    await a.create({ n: 1 });
    await b.pullFrom(a);
    const restored = await open(old);
    const { tip: _tip, tips: _tips, ...hello } = await b.syncHello();
    await expectCode(restored.checkPeer(hello), "REWIND_DETECTED");
    expect(await restored.syncState()).toMatchObject({ rewound: true });
  });

  it("sends its newest entry and the tips it saw in its hello, which an older engine ignores", async () => {
    const { a, b } = await pair();
    const hello = await a.syncHello();
    expect(hello.tip).toEqual({ seq: expect.any(Number), entry: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect(Object.keys(hello.tips ?? {})).toEqual([b.instanceId]);
    for (const bad of [{ tip: 3 }, { tip: { seq: -1, entry: "x".repeat(43) } }, { tips: { [b.instanceId]: { seq: 1 } } }, { tips: { notAnId: { seq: 1, entry: "x".repeat(43) } } }]) {
      await expectCode(Promise.resolve().then(() => parseHello({ ...hello, ...bad })), "INVALID_HANDSHAKE");
    }
    const { tip: _tip, tips: _tips, registration: _registration, ...older } = hello;
    expect(parseHello(older)).toEqual(older);
  });

  it("marks a replica rewound when a batch brings back a write of its own it doesn't hold", async () => {
    // c gets a's write d through b, in a batch that isn't the last of its
    // pull, so c learns nothing of how far a's log went; and c never checks
    // a's hello. Only d itself shows the restored a went back.
    const { a, b, aAdapter } = await pair();
    const { db: c } = await fromTicket(b);
    await a.pullFrom(b);
    await b.pullFrom(c);
    await c.pullFrom(b);
    const old = track(aAdapter.rawCopy());
    hours(1);
    const d = await a.create({ n: 1 });
    await b.pullFrom(a);
    await b.create({ n: 2 });
    await c.checkPeer(await b.syncHello());
    const batch = await b.exportChanges({ since: await c.syncPosition(b.instanceId), limit: 1 });
    expect(await c.applyChanges(batch)).toMatchObject({ hasMore: true });
    expect(await c.get(d.id)).toBeDefined();

    const restored = await open(old);
    const error = await expectCode(restored.pullFrom(c), "REWIND_DETECTED");
    expect(error.message).toContain("another replica holds a write of this one that it doesn't have");
    expect(await restored.syncState()).toMatchObject({ rewound: true });
    expect(await restored.get(d.id)).toBeUndefined();
  });
});

describe("retireReplica", () => {
  it("retires another replica: everyone who learns of it refuses it, and it stops once it learns", async () => {
    const { a, b } = await pair();
    const { db: c } = await fromTicket(a);
    await b.pullFrom(a);
    await a.retireReplica(c.instanceId);
    await b.pullFrom(a);
    await expectCode(a.pullFrom(c), "SYNC_MISMATCH");
    await expectCode(b.pullFrom(c), "SYNC_MISMATCH");
    // c can still pull (export doesn't know the puller), and learns it is retired.
    await c.pullFrom(b);
    expect(await c.syncState()).toMatchObject({ retired: true });
    await expectCode(c.create({ n: 1 }), "READ_ONLY");
    await expectCode(c.syncHello(), "SYNC_MISMATCH");
    expect((await a.replicas()).find((replica) => replica.instanceId === c.instanceId)).toMatchObject({ status: "retired" });
  });

  it("shows in replicas() which replicas are retired, and which replica introduced each", async () => {
    const { a, b } = await pair();
    const { db: c } = await fromTicket(b);
    await a.pullFrom(b);
    const listing = async (db: Database) =>
      Object.fromEntries((await db.replicas()).map((replica) => [replica.instanceId, [replica.status, replica.introducedBy]]));
    expect(await listing(a)).toEqual({
      [a.instanceId]: ["active", undefined],
      [b.instanceId]: ["active", a.instanceId],
      [c.instanceId]: ["active", b.instanceId],
    });
    expect((await a.replicas()).find((replica) => replica.instanceId === a.instanceId)).not.toHaveProperty("introducedBy");
    await a.retireReplica(c.instanceId);
    expect((await listing(a))[c.instanceId]).toEqual(["retired", b.instanceId]);
    // b shows c active until the retirement reaches it.
    expect((await listing(b))[c.instanceId]).toEqual(["active", b.instanceId]);
    await b.pullFrom(a);
    expect(await listing(b)).toEqual(await listing(a));
    // c learns its own retirement, and still lists every replica.
    await c.pullFrom(b);
    expect((await listing(c))[c.instanceId]).toEqual(["retired", b.instanceId]);
  });

  it("is refused for this replica itself, an unknown one and for non-admins; twice does nothing", async () => {
    const { a, b, aAdapter } = await pair();
    await expectCode(a.retireReplica(a.instanceId), "NOT_SUPPORTED");
    await expectCode(a.retireReplica("2f6f0c4e-4d7b-4a3e-9a9e-0b1c2d3e4f50"), "NOT_FOUND");
    await expect(a.retireReplica(3 as unknown as string)).rejects.toThrow(TypeError);
    const acl = await a.getAcl();
    acl.readers = ["alice", "bob"];
    await acl.save();
    await expectCode((await bob.openDatabase(aAdapter, { now })).retireReplica(b.instanceId), "ACCESS_DENIED");
    await a.retireReplica(b.instanceId);
    const lastSeq = (await a.syncHello()).lastSeq;
    await a.retireReplica(b.instanceId);
    expect((await a.syncHello()).lastSeq).toBe(lastSeq);
  });
});

describe("retirement racing a replica's own registration write", () => {
  it("ends retired on every replica", async () => {
    const { a, b } = await pair();
    // fresh's first open writes its engine's level into its registration;
    // b has only the introducer's version when it retires fresh.
    const fresh = await alice.openDatabase(memory(), { now, replicaOf: await a.registerReplica() });
    await b.pullFrom(a);
    await b.retireReplica(fresh.instanceId);
    await a.pullFrom(fresh);
    await a.pullFrom(b);
    await b.pullFrom(a);
    for (const db of [a, b]) {
      const registration = (await db.replicas()).find((replica) => replica.instanceId === fresh.instanceId);
      expect(registration).toMatchObject({ status: "retired", introducedBy: a.instanceId, maxLevel: 4 });
    }
    await expectCode(a.pullFrom(fresh), "SYNC_MISMATCH");
    await expectCode(b.pullFrom(fresh), "SYNC_MISMATCH");
    await fresh.pullFrom(a);
    expect(await fresh.syncState()).toMatchObject({ retired: true });
  });
});

describe("backups and adoption", () => {
  it("makes a consistent backup that reads, refuses writes and sync, and that 0.7.0's format refuses", async () => {
    const source = file("source.cromdb");
    const a = await open(source);
    const kept = await a.create({ n: 1 });
    await (await a.create({ n: 2 })).delete();
    const target = file("backup.cromdb");
    await a.backup(target);
    const raw = new BetterSqlite(join(directory, "backup.cromdb"), { readonly: true });
    expect(raw.pragma("user_version", { simple: true })).toBe(3);
    raw.close();

    const backup = await open(target);
    expect(backup.instanceId).toBe(a.instanceId);
    expect(await backup.get(kept.id)).toMatchObject({ content: { n: 1 } });
    expect(await backup.syncState()).toMatchObject({ backupOf: a.instanceId, rewound: false, retired: false });
    // Opening a backup writes nothing, not even the engine's level, which
    // an ordinary open records when the registration lacks it.
    const own = registrationDocId(a.databaseId, a.instanceId);
    const stored = target.getDocument(own);
    if (stored === undefined) throw new Error("no registration");
    target.putDocument({ ...stored, content: { ...stored.content, maxLevel: 3 } });
    const before = target.lastSeq();
    await open(target);
    expect(target.lastSeq()).toBe(before);
    expect(target.getDocument(own)?.content["maxLevel"]).toBe(3);
    await expectCode(backup.create({ n: 3 }), "READ_ONLY");
    await expectCode(backup.syncHello(), "SYNC_MISMATCH");
    await expectCode(backup.pullFrom(a), "SYNC_MISMATCH");
    await expectCode(a.pullFrom(backup), "SYNC_MISMATCH");
    await expectCode(backup.purge(), "READ_ONLY");
    await expectCode(backup.backup(memory()), "READ_ONLY");
    expect(target.lastSeq()).toBe(before);
  });

  it("is refused into a storage that isn't empty, or its own, and for non-admins", async () => {
    const source = memory();
    const a = await open(source);
    const full = memory();
    await open(full);
    await expectCode(a.backup(full), "INVALID_DATABASE");
    await expectCode(a.backup(source), "INVALID_DATABASE");
    await expect(a.backup({} as StorageAdapter)).rejects.toThrow(TypeError);
    const acl = await a.getAcl();
    acl.readers = ["alice", "bob"];
    await acl.save();
    const target = memory();
    await expectCode((await bob.openDatabase(source, { now })).backup(target), "ACCESS_DENIED");
    expect(target.isEmpty()).toBe(true);
  });

  it("adopts a backup when it is the only replica left: a new ID, the old one retired, writable", async () => {
    const source = memory();
    const a = await open(source);
    await a.saveSettings({ purgeAfterDays: 30 });
    const doc = await a.create({ n: 1 });
    const backup = memory();
    await a.backup(backup);
    const second = track(backup.rawCopy());
    source.close();

    const adopted = await open(backup, { adopt: true });
    expect(adopted.instanceId).not.toBe(a.instanceId);
    // The new ID is stored, not only reported.
    expect((await open(backup)).instanceId).toBe(adopted.instanceId);
    expect(await adopted.syncState()).toMatchObject({ rewound: false, retired: false });
    expect((await adopted.syncState()).backupOf).toBeUndefined();
    expect(await adopted.getSettings()).toEqual({ purgeAfterDays: 30 });
    const loaded = await adopted.get<{ n: number }>(doc.id);
    expect(loaded?.content.n).toBe(1);
    (loaded as NonNullable<typeof loaded>).content.n = 2;
    await (loaded as NonNullable<typeof loaded>).save();
    const replicas = await adopted.replicas();
    expect(replicas.map((replica) => replica.instanceId).sort()).toEqual([a.instanceId, adopted.instanceId].sort());
    expect(replicas.find((replica) => replica.instanceId === a.instanceId)).toMatchObject({ status: "retired" });
    expect(replicas.find((replica) => replica.instanceId === adopted.instanceId)).toMatchObject({ status: "active", introducedBy: a.instanceId });
    expect(backup.getDocument(registrationDocId(a.databaseId, a.instanceId))?.content["status"]).toBe("retired");

    // Another replica of the same backup becomes another replica, never the same ID.
    const other = await open(second, { adopt: true });
    expect(other.instanceId).not.toBe(adopted.instanceId);
    expect(other.instanceId).not.toBe(a.instanceId);
    // And a replica made from the adopted one syncs with it.
    const { db: next } = await fromTicket(adopted);
    expect((await next.get<{ n: number }>(doc.id))?.content.n).toBe(2);
  });

  it("refuses to adopt what isn't a backup, for non-admins, and with other options", async () => {
    const a = await open(memory());
    const plain = memory();
    await open(plain);
    await expectCode(open(plain, { adopt: true }), "NOT_SUPPORTED");
    const backup = memory();
    await a.backup(backup);
    await expect(alice.openDatabase(backup, { now, adopt: "yes" as unknown as boolean })).rejects.toThrow(TypeError);
    await expect(alice.openDatabase(backup, { now, adopt: true, replicaName: "x" })).rejects.toThrow(TypeError);
    await expectCode(bob.openDatabase(backup, { now, adopt: true }), "ACCESS_DENIED");
    // Still a backup after the refusals.
    expect(await (await open(backup)).syncState()).toMatchObject({ backupOf: a.instanceId });
  });

  it("leaves the adopted replica unknown to replicas still in use, which refuse it", async () => {
    const { a, b, aAdapter } = await pair();
    const backup = memory();
    await a.backup(backup);
    void aAdapter;
    const adopted = await open(backup, { adopt: true });
    await expectCode(b.pullFrom(adopted), "SYNC_MISMATCH");
  });

  it("keeps a stale replica's backup stale", async () => {
    const { a, b } = await pair();
    await (await a.create({ n: 1 })).delete();
    time += 91 * DAY_MS;
    await a.purge();
    await b.create({ only: "b" });
    await expectCode(b.pullFrom(a), "STALE_REPLICA");
    const backup = memory();
    await b.backup(backup);
    const adopted = await open(backup, { adopt: true });
    expect(await adopted.syncState()).toMatchObject({ stale: true });
    await expectCode(adopted.create({ n: 2 }), "READ_ONLY");
  });
});

describe("recover and suspects", () => {
  /**
   * a and b; b goes offline. On a: d1 is deleted and purged after 91 days,
   * which leaves b stuck stale. On b meanwhile: d2 is made (only b has it),
   * d3 edited while a edits it too, d4 deleted while a keeps it.
   */
  async function stuck() {
    const { a, b, bAdapter } = await pair();
    const d1 = await a.create({ d: 1 });
    const d3 = await a.create({ d: 3 });
    const d4 = await a.create({ d: 4 });
    await b.pullFrom(a);
    hours(1);
    await (await a.get(d1.id))?.delete();
    const onA3 = (await a.get<{ d: number; by?: string }>(d3.id)) as NonNullable<Awaited<ReturnType<Database["get"]>>>;
    onA3.content = { d: 3, by: "a" };
    await onA3.save();
    const d2 = await b.create({ d: 2 });
    const onB3 = (await b.get<{ d: number; by?: string }>(d3.id)) as NonNullable<Awaited<ReturnType<Database["get"]>>>;
    onB3.content = { d: 3, by: "b" };
    await onB3.save();
    await (await b.get(d4.id))?.delete();
    time += 91 * DAY_MS;
    await a.purge();
    await expectCode(b.pullFrom(a), "STALE_REPLICA");
    const { db: n, adapter: nAdapter } = await fromTicket(a);
    return { a, b, bAdapter, n, nAdapter, ids: { d1: d1.id, d2: d2.id, d3: d3.id, d4: d4.id } };
  }

  it("finds each kind of suspect, and nothing the new replica already has", async () => {
    const { n, bAdapter, ids, b } = await stuck();
    const result = await n.recover(bAdapter);
    expect(result).toMatchObject({ suspects: 4, seen: 0 });
    const suspects = await n.suspects();
    const reasons = Object.fromEntries(suspects.map((suspect) => [suspect.documentId, suspect.reason]));
    expect(reasons).toEqual({ [ids.d1]: "absent", [ids.d2]: "absent", [ids.d3]: "concurrent", [ids.d4]: "deleted" });
    for (const suspect of suspects) {
      expect(suspect.from).toBe(b.instanceId);
    }
    expect(suspects.find((suspect) => suspect.documentId === ids.d4)?.document.deleted).toBe(true);
    expect(suspects.find((suspect) => suspect.documentId === ids.d2)?.current).toBeUndefined();
    expect(suspects.find((suspect) => suspect.documentId === ids.d3)?.current).toEqual(expect.any(String));
    expect((await n.recover(bAdapter)).suspects).toBe(0);
  });

  it("accepts, accepts with content and discards; accepted writes sync and win", async () => {
    const { a, n, bAdapter, ids } = await stuck();
    await n.recover(bAdapter);
    const byId = new Map((await n.suspects()).map((suspect) => [suspect.documentId, suspect]));
    const d2 = byId.get(ids.d2);
    const d3 = byId.get(ids.d3);
    const d4 = byId.get(ids.d4);
    const d1 = byId.get(ids.d1);
    if (d1 === undefined || d2 === undefined || d3 === undefined || d4 === undefined) throw new Error("missing suspect");

    await d2.accept();
    await expect(d3.accept()).rejects.toThrow(TypeError);
    await expectCode(d3.accept({ ifVersion: "not the version" }), "STALE_DOCUMENT");
    await d3.accept({ ifVersion: d3.current as string });
    await d4.accept({ ifVersion: d4.current as string });
    await expect(d1.acceptWithContent({ content: { d: 1, merged: true } })).resolves.toBeDefined();
    expect(await n.suspects()).toEqual([]);
    await expectCode(d2.discard(), "NOT_FOUND");

    expect((await n.get<{ d: number }>(ids.d2))?.content).toEqual({ d: 2 });
    const onN3 = await n.get<{ d: number; by: string }>(ids.d3);
    expect(onN3?.content).toEqual({ d: 3, by: "b" });
    expect(await onN3?.conflict()).toBeUndefined();
    expect(await n.get(ids.d4)).toBeUndefined();
    expect((await n.get(ids.d1))?.content).toEqual({ d: 1, merged: true });

    await a.pullFrom(n);
    expect((await a.get<{ d: number; by: string }>(ids.d3))?.content).toEqual({ d: 3, by: "b" });
    expect(await a.get(ids.d4)).toBeUndefined();
    expect((await a.get(ids.d2))?.content).toEqual({ d: 2 });
  });

  it("never offers a discarded suspect again, nor one the replica already had", async () => {
    const { n, bAdapter } = await stuck();
    await n.recover(bAdapter);
    for (const suspect of await n.suspects()) {
      await suspect.discard();
    }
    expect(await n.recover(bAdapter)).toMatchObject({ suspects: 0 });
    expect(await n.suspects()).toEqual([]);
  });

  it("looks up one pending suspect by its key, and nothing once it is decided", async () => {
    const { n, nAdapter, bAdapter, ids } = await stuck();
    await n.recover(bAdapter);
    const listed = await n.suspects<{ d: number; by?: string }>();
    for (const suspect of listed) {
      const found = await n.suspect<{ d: number; by?: string }>(suspect.key);
      expect(found).toBeDefined();
      expect({ ...found, document: found?.document.content }).toEqual({ ...suspect, document: suspect.document.content });
      expect(found?.document.deleted).toBe(suspect.document.deleted);
    }
    expect(await n.suspect(`${ids.d2}|{}`)).toBeUndefined();
    await expect(n.suspect(3 as unknown as string)).rejects.toThrow(TypeError);

    const byId = new Map(listed.map((suspect) => [suspect.documentId, suspect]));
    const d2 = byId.get(ids.d2);
    const d4 = byId.get(ids.d4);
    if (d2 === undefined || d4 === undefined) throw new Error("missing suspect");
    // Accepting the one looked up writes the same as accepting the listed one.
    await (await n.suspect(d2.key))?.accept();
    expect((await n.get<{ d: number }>(ids.d2))?.content).toEqual({ d: 2 });
    expect(await n.suspect(d2.key)).toBeUndefined();
    await d4.discard();
    expect(await n.suspect(d4.key)).toBeUndefined();

    const acl = await n.getAcl();
    acl.readers = ["alice", "bob"];
    await acl.save();
    const remaining = (await n.suspects())[0];
    if (remaining === undefined) throw new Error("no suspect left");
    await expectCode((await bob.openDatabase(nAdapter, { now })).suspect(remaining.key), "ACCESS_DENIED");
  });

  it("keeps suspects across a restart", async () => {
    const { a, bAdapter } = await stuck();
    const path = join(directory, "n.cromdb");
    const nFile = track(SqliteAdapter.open(path));
    const n = await alice.openDatabase(nFile, { now, replicaOf: await a.registerReplica() });
    await n.pullFrom(a);
    await n.recover(bAdapter);
    const keys = (await n.suspects()).map((suspect) => suspect.key);
    nFile.close();
    const reopened = await open(track(SqliteAdapter.open(path)));
    expect((await reopened.suspects()).map((suspect) => suspect.key)).toEqual(keys);
  });

  it("is refused for a file of its own, another database, an adapter without suspects, and on a replica that takes no writes", async () => {
    const { n, nAdapter, bAdapter, b } = await stuck();
    await expectCode(n.recover(track(nAdapter.rawCopy())), "SYNC_MISMATCH");
    await expectCode(n.recover(nAdapter), "SYNC_MISMATCH");
    const other = memory();
    await open(other);
    await expectCode(n.recover(other), "SYNC_MISMATCH");
    const backup = memory();
    await n.backup(backup);
    await expectCode((await open(backup)).recover(bAdapter), "READ_ONLY");
    nAdapter.putSuspect = undefined;
    await expectCode(n.recover(bAdapter), "NOT_SUPPORTED");
    void b;
  });

  it("takes over what still waits for a decision when a replica is replaced again, and leaves what was decided", async () => {
    const { a, aAdapter } = await pair();
    const [kept, dropped] = [await a.create({ n: 1 }), await a.create({ n: 2 })];
    const second = await fromTicket(a);
    await second.db.pullFrom(a);
    for (const doc of [kept, dropped]) {
      const mine = (await second.db.get<{ n: number }>(doc.id)) as NonNullable<Awaited<ReturnType<Database["get"]>>> & { content: { n: number } };
      mine.content = { n: mine.content.n + 10 };
      await mine.save();
    }
    const third = await fromTicket(a);
    await third.db.pullFrom(a);
    expect(await third.db.recover(second.adapter)).toMatchObject({ suspects: 2 });
    await (await third.db.suspects()).find((one) => one.documentId === dropped.id)?.discard();
    const fourth = await fromTicket(a);
    await fourth.db.pullFrom(a);
    expect(await fourth.db.recover(third.adapter)).toMatchObject({ suspects: 1 });
    const [left, ...more] = await fourth.db.suspects<{ n: number }>();
    expect([left?.documentId, left?.document.content.n, left?.from, more.length]).toEqual([kept.id, 11, second.db.instanceId, 0]);
    expect(await fourth.db.recover(third.adapter)).toMatchObject({ suspects: 0 });
    expect(aAdapter.suspects?.("pending", undefined, 10) ?? []).toEqual([]);
  });

  it("lets a stuck replica be replaced: recover, then retire the old ID, which everyone then refuses", async () => {
    const { a, b, n, bAdapter } = await stuck();
    await n.recover(bAdapter);
    await n.retireReplica(b.instanceId);
    await a.pullFrom(n);
    await expectCode(a.pullFrom(b), "SYNC_MISMATCH");
    // The stuck replica can't learn it is retired: it doesn't know the new
    // replica, and a pull from a refuses it as stale first. It still takes
    // no writes, as a stale replica.
    await expectCode(b.pullFrom(n), "SYNC_MISMATCH");
    await expectCode(b.pullFrom(a), "STALE_REPLICA");
    await expectCode(b.create({ n: 1 }), "READ_ONLY");
  });
});

describe("recovering from a replica that went back and was written to", () => {
  type Note = { text: string };

  async function write(db: Database, id: string, text: string): Promise<void> {
    const doc = await db.get<Note>(id);
    if (doc === undefined) throw new Error(`no document ${id}`);
    doc.content = { text };
    await doc.save();
  }

  /**
   * b holds what a wrote after a's file was copied. The file, opened in a's
   * place, then writes the same documents: its versions have the clocks b
   * holds for a's.
   */
  async function wentBack() {
    const { a, b, aAdapter, bAdapter } = await pair();
    const ids: Record<"both" | "same" | "gone" | "ahead" | "shared", string> = { both: "", same: "", gone: "", ahead: "", shared: "" };
    for (const name of Object.keys(ids) as (keyof typeof ids)[]) {
      ids[name] = (await a.create<Note>({ text: "start" })).id;
    }
    const copies = [track(aAdapter.rawCopy()), track(aAdapter.rawCopy())] as const;
    hours(1);
    await write(a, ids.both, "seen by b");
    await write(a, ids.same, "the same");
    await write(a, ids.gone, "kept by b");
    await write(a, ids.ahead, "first");
    await write(a, ids.ahead, "second");
    const shared = await a.get<Note>(ids.shared);
    if (shared === undefined) throw new Error("no document");
    shared.readers = ["bob"];
    await shared.save();
    await b.pullFrom(a);
    hours(1);
    const [oldAdapter, otherAdapter] = copies;
    const old = await open(oldAdapter);
    await write(old, ids.both, "only on the old file");
    await write(old, ids.same, "the same");
    await (await old.get(ids.gone))?.delete();
    await write(old, ids.ahead, "lost");
    const oldShared = await old.get<Note>(ids.shared);
    if (oldShared === undefined) throw new Error("no document");
    oldShared.readers = ["alice"];
    await oldShared.save();
    return { a, b, bAdapter, oldAdapter, otherAdapter, ids };
  }

  it("finds a version whose clock is here with other content, and not one that says the same", async () => {
    const { b, oldAdapter, ids } = await wentBack();
    // "same" says the same. "ahead" was written once on the old file and
    // twice before: its clock is before the one here, so it can't be told
    // from the version b had there.
    expect(await b.recover(oldAdapter)).toEqual({ suspects: 3, known: 2, seen: 0 });
    const suspects = await b.suspects<Note>();
    expect(Object.fromEntries(suspects.map((suspect) => [suspect.documentId, suspect.reason]))).toEqual({
      [ids.both]: "concurrent",
      [ids.gone]: "deleted",
      [ids.shared]: "concurrent",
    });
    const both = suspects.find((suspect) => suspect.documentId === ids.both);
    expect(both?.document.content).toEqual({ text: "only on the old file" });
    expect(await b.recover(oldAdapter)).toEqual({ suspects: 0, known: 0, seen: 5 });
  });

  it("accepts one as a version after both, which every replica takes", async () => {
    const { a, b, oldAdapter, ids } = await wentBack();
    await b.recover(oldAdapter);
    const both = (await b.suspects<Note>()).find((suspect) => suspect.documentId === ids.both);
    if (both?.current === undefined) throw new Error("no suspect");
    await both.accept({ ifVersion: both.current });
    await a.pullFrom(b);
    for (const db of [a, b]) {
      const doc = await db.get<Note>(ids.both);
      expect(doc?.content).toEqual({ text: "only on the old file" });
      expect(await doc?.conflict()).toBeUndefined();
    }
    expect((await b.recover(oldAdapter)).suspects).toBe(0);
  });

  it("shows where two replicas already differ under one clock: recover on one from a backup of the other", async () => {
    const { a, b, ids, oldAdapter } = await wentBack();
    // c takes the old file's versions before anyone catches it, then syncs
    // with b: equal clocks, so both keep what they have, with no conflict.
    const old = await open(oldAdapter);
    const { db: c } = await fromTicket(old);
    await a.pullFrom(b);
    const text = async (db: Database) => (await db.get<Note>(ids.both))?.content.text;
    const backup = memory();
    await c.backup(backup);
    expect(await text(c)).toBe("only on the old file");
    expect(await text(b)).toBe("seen by b");
    expect((await b.recover(backup)).suspects).toBe(3);
    const both = (await b.suspects<Note>()).find((suspect) => suspect.documentId === ids.both);
    expect(both?.document.content.text).toBe("only on the old file");
  });

  it("never offers a discarded one again", async () => {
    const { b, oldAdapter } = await wentBack();
    await b.recover(oldAdapter);
    for (const suspect of await b.suspects()) await suspect.discard();
    expect(await b.recover(oldAdapter)).toEqual({ suspects: 0, known: 0, seen: 5 });
    expect(await b.suspects()).toEqual([]);
  });

  it("finds what an engine before 0.8.2 called known, recovering again from the same file", async () => {
    const { b, bAdapter, oldAdapter, ids } = await wentBack();
    await b.recover(oldAdapter);
    // As those engines left it: every version whose clock was here known,
    // with nothing kept of it.
    for (const suspect of bAdapter.suspects?.("pending", undefined, 100) ?? []) {
      bAdapter.putSuspect?.({ ...suspect, state: "known", reason: "known", version: null });
    }
    expect(await b.suspects()).toEqual([]);
    expect(await b.recover(oldAdapter)).toEqual({ suspects: 3, known: 0, seen: 2 });
    expect((await b.suspects()).map((suspect) => suspect.documentId).sort()).toEqual([ids.both, ids.gone, ids.shared].sort());
  });

  it("keeps apart versions with one clock from two such files, whatever order they are recovered in", async () => {
    const { b, oldAdapter, otherAdapter, ids } = await wentBack();
    await write(await open(otherAdapter), ids.both, "only on the other replica");
    // The other replica's untouched documents are before what b holds.
    expect(await b.recover(otherAdapter)).toEqual({ suspects: 1, known: 4, seen: 0 });
    expect((await b.recover(oldAdapter)).suspects).toBe(3);
    const texts = (await b.suspects<Note>()).filter((suspect) => suspect.documentId === ids.both);
    expect(texts.map((suspect) => suspect.document.content.text).sort()).toEqual(["only on the old file", "only on the other replica"]);
    for (const { key } of texts) expect((await b.suspect(key))?.key).toBe(key);
    expect((await b.recover(oldAdapter)).suspects).toBe(0);
    expect((await b.recover(otherAdapter)).suspects).toBe(0);
    // Deciding one decides the document.
    const [first] = texts;
    if (first?.current === undefined) throw new Error("no suspect");
    await first.accept({ ifVersion: first.current });
    expect((await b.suspects()).some((suspect) => suspect.documentId === ids.both)).toBe(false);
  });
});

describe("a database made by 0.7.0", () => {
  it("opens, backs up, is adopted and recovered from, at level 4", async () => {
    const seed = track(new TestAdapter("alice", "0.7.0"));
    const db = await open(seed);
    expect(db.level).toBe(4);
    const doc = await db.create({ made: "on a 0.7.0 file" });
    const backup = memory();
    await db.backup(backup);
    const adopted = await open(backup, { adopt: true });
    expect((await adopted.get<{ made: string }>(doc.id))?.content.made).toBe("on a 0.7.0 file");
    const other = track(new TestAdapter("alice", "0.7.0"));
    const fresh = await open(other);
    await expectCode(fresh.recover(seed), "SYNC_MISMATCH");
  });
});

describe("spaceUsage", () => {
  // 300 documents written to a file, purged and compacted: slow on some CI runners.
  it("reports the file's size and free space, which compact gives back", async () => {
    const adapter = file("space.cromdb");
    const db = await open(adapter);
    for (let n = 0; n < 300; n++) {
      await (await db.create({ n, padding: "x".repeat(500) })).delete();
    }
    time += 91 * DAY_MS;
    await db.purge();
    const before = adapter.spaceUsage();
    expect(before.freeBytes).toBeGreaterThan(0);
    expect(before.totalBytes).toBeGreaterThan(before.freeBytes);
    adapter.compact();
    const after = adapter.spaceUsage();
    expect(after.freeBytes).toBeLessThan(before.freeBytes);
    expect(after.totalBytes).toBeLessThan(before.totalBytes);
  }, 30_000);
});
