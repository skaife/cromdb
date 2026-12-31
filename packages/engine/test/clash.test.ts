// Two versions of one document with the same clock but different content,
// which only a replica that went back and was written to can make: both are kept
// and shown on every replica, and settling one settles it everywhere. The
// same for access lists, as a warning.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../src/database.js";
import type { DocumentEnvelope } from "../src/envelope.js";
import { Session } from "../src/session.js";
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
type Content = { n: number };
const value = async ({ db }: Replica, id: string): Promise<number | undefined> => (await db.get<Content>(id))?.content.n;
const edit = async ({ db }: Replica, id: string, n: number): Promise<void> => {
  const doc = await db.get<Content>(id);
  if (doc === undefined) throw new Error("no such document");
  doc.content = { n };
  await doc.save();
};
const settle = async (...all: Replica[]): Promise<void> => {
  for (let round = 0; round < 3; round++) for (const x of all) for (const y of all) if (x !== y) await x.db.pullFrom(y.db);
};
const waiting = async ({ db }: Replica): Promise<number[]> => (await db.suspects<Content>()).map((suspect) => suspect.document.content.n ?? -1).sort((a, b) => a - b);
const quiet = async (...all: Replica[]): Promise<void> => {
  const ends = all.map(({ storage }) => storage.lastSeq());
  await settle(...all);
  expect(all.map(({ storage }) => storage.lastSeq())).toEqual(ends);
};

/** Puts a row in place as if written there, under a clock another replica used too: what a replica that went back unnoticed leaves. */
function plant({ storage }: Replica, row: DocumentEnvelope): void {
  storage.putDocument(row);
  storage.appendChange({ docId: row.id, vectorClock: row.vectorClock, op: row.deleted ? "delete" : "put", instanceId: row.updatedOn, updatedBy: row.updatedBy, timestamp: row.updatedAt, suspect: false, suspectReason: null });
}

/** a, b and c with one document: 1 and 2 with the same clock, 1 on a and c, 2 on b. */
async function clashed(): Promise<{ a: Replica; b: Replica; c: Replica; id: string }> {
  const first = memory();
  const a = { storage: first, db: await alice.openDatabase(first, { now }) };
  const { id } = await a.db.create({ n: 0 });
  const others: Replica[] = [];
  for (let i = 0; i < 2; i++) {
    const storage = memory();
    others.push({ storage, db: await alice.openDatabase(storage, { now, replicaOf: await a.db.registerReplica() }) });
  }
  const [b, c] = others as [Replica, Replica];
  await settle(a, b, c);
  await edit(a, id, 1);
  const row = a.storage.getDocument(id) as DocumentEnvelope;
  await c.db.pullFrom(a.db);
  plant(b, { ...row, content: { n: 2 }, updatedAt: now().toISOString() });
  return { a, b, c, id };
}

describe("one clock, two contents", () => {
  it("both are kept: each replica keeps its own and shows the other, and nothing goes round for ever", async () => {
    const { a, b, c, id } = await clashed();
    await settle(a, b, c);
    expect([await value(a, id), await value(b, id), await value(c, id)]).toEqual([1, 2, 1]);
    expect([await waiting(a), await waiting(b), await waiting(c)]).toEqual([[2], [1], [2]]);
    const [suspect] = await b.db.suspects<Content>();
    expect(suspect).toMatchObject({ documentId: id, reason: "concurrent", sameClock: true });
    await quiet(a, b, c);
  });

  it("is noticed whichever way the first sync goes", async () => {
    for (const way of ["a", "b"] as const) {
      const { a, b, c, id } = await clashed();
      const [from, to] = way === "a" ? [a, b] : [b, a];
      await to.db.pullFrom(from.db);
      await from.db.pullFrom(to.db);
      expect([await waiting(a), await waiting(b)]).toEqual([[2], [1]]);
      await settle(a, b, c);
      expect(await waiting(c)).toEqual([2]);
      expect(await value(a, id)).toBe(1);
    }
  });

  it.each([
    ["the other one accepted", async (suspect: Awaited<ReturnType<Database["suspects"]>>[number] | undefined): Promise<void> => void (await suspect?.accept({ ifVersion: suspect.current ?? "" })), 2],
    ["its own kept", async (suspect: Awaited<ReturnType<Database["suspects"]>>[number] | undefined): Promise<void> => suspect?.discard(), 1],
    ["both merged", async (suspect: Awaited<ReturnType<Database["suspects"]>>[number] | undefined): Promise<void> => void (await suspect?.acceptWithContent({ content: { n: 3 }, ifVersion: suspect.current ?? "" })), 3],
  ] as const)("%s on one replica: settled everywhere, and the others' suspects close by themselves", async (_name, decide, expected) => {
    const { a, b, c, id } = await clashed();
    await settle(a, b, c);
    await decide((await a.db.suspects())[0]);
    expect(await waiting(a)).toEqual([]);
    await settle(a, b, c);
    for (const replica of [a, b, c]) {
      expect(await value(replica, id)).toBe(expected);
      expect(await waiting(replica)).toEqual([]);
      expect(await (await replica.db.get(id))?.conflict()).toBeUndefined();
    }
    await edit(b, id, 9);
    await settle(a, b, c);
    expect([await value(a, id), await waiting(a), await waiting(c)]).toEqual([9, [], []]);
    await quiet(a, b, c);
  });

  it("decided differently on two replicas at once: an ordinary conflict", async () => {
    const { a, b, c, id } = await clashed();
    await settle(a, b, c);
    const [onA] = await a.db.suspects();
    await onA?.accept({ ifVersion: onA.current ?? "" });
    await (await b.db.suspects())[0]?.acceptWithContent({ content: { n: 7 }, ifVersion: (await b.db.suspects())[0]?.current ?? "" });
    await settle(a, b, c);
    for (const replica of [a, b, c]) {
      const conflict = await (await replica.db.get<Content>(id))?.conflict();
      expect(conflict?.versions.map((version) => version.document.content.n).sort()).toEqual([2, 7]);
      expect(await waiting(replica)).toEqual([]);
    }
  });

  it("edited on before anyone decided: the version the edit wasn't made from stays, on every replica", async () => {
    const { a, b, c, id } = await clashed();
    await settle(a, b, c);
    await edit(a, id, 10);
    await settle(a, b, c);
    for (const replica of [a, b, c]) {
      expect(await value(replica, id)).toBe(10);
      expect(await waiting(replica)).toEqual([2]);
    }
    const [suspect] = await c.db.suspects();
    await suspect?.accept({ ifVersion: suspect.current ?? "" });
    await settle(a, b, c);
    for (const replica of [a, b, c]) expect([await value(replica, id), await waiting(replica)]).toEqual([2, []]);
  });

  it("deleted on one side, edited on the other, with one clock", async () => {
    const { a, b, c, id } = await clashed();
    const row = b.storage.getDocument(id) as DocumentEnvelope;
    plant(b, { ...row, deleted: true, deletedAt: now().toISOString(), content: {}, fieldTypes: {} });
    await settle(a, b, c);
    expect([await value(a, id), await value(b, id)]).toEqual([1, undefined]);
    const [onA] = await a.db.suspects();
    expect(onA?.document.deleted).toBe(true);
    await onA?.discard();
    await settle(a, b, c);
    for (const replica of [a, b, c]) expect([await value(replica, id), await waiting(replica)]).toEqual([1, []]);
  });

  it("the same content under one clock is no clash, whoever wrote it when", async () => {
    const { a, b, c, id } = await clashed();
    plant(b, { ...(b.storage.getDocument(id) as DocumentEnvelope), content: { n: 1 }, updatedAt: now().toISOString() });
    await settle(a, b, c);
    for (const replica of [a, b, c]) expect(await waiting(replica)).toEqual([]);
    await quiet(a, b, c);
  });

  it("keeping one's own needs the access a save needs, and a replica that takes writes", async () => {
    const { a, b, c } = await clashed();
    await settle(a, b, c);
    a.storage.setLocal("stale", JSON.stringify({ source: b.db.instanceId, required: { [b.db.instanceId]: 1e9 }, at: now().toISOString() }));
    const [suspect] = await a.db.suspects();
    await expectCode(suspect?.discard() ?? Promise.resolve(), "READ_ONLY");
    expect(await waiting(a)).toEqual([2]);
  });

  it("costs an ordinary document's clock nothing", async () => {
    const { a, b, c } = await clashed();
    await settle(a, b, c);
    const { id } = await a.db.create({ n: 1 });
    await edit(a, id, 2);
    expect(a.storage.getDocument(id)?.vectorClock).toEqual({ [a.db.instanceId]: 2 });
  });
});

describe("one clock, two access lists", () => {
  it("neither replaces the other; an admin sees both, on both sides, until the lists are saved again", async () => {
    const { a, b, c } = await clashed();
    const save = async ({ db }: Replica, reader: string): Promise<void> => {
      const acl = await db.getAcl();
      acl.readers = ["alice", reader];
      await acl.save();
    };
    await save(a, "bob");
    await c.db.pullFrom(a.db);
    const row = a.storage.allDocuments().find((envelope) => envelope.kind === "system" && "readers" in envelope.content) as DocumentEnvelope;
    plant(b, { ...row, content: { ...row.content, readers: ["alice", "carol"] }, updatedAt: now().toISOString() });
    await settle(a, b, c);
    const readers = async ({ db }: Replica) => [(await db.getAcl()).readers, (await db.accessDifferences()).map((difference) => [difference.why, difference.lists.readers])];
    expect(await readers(a)).toEqual([["alice", "bob"], [["synced", ["alice", "carol"]]]]);
    expect(await readers(b)).toEqual([["alice", "carol"], [["synced", ["alice", "bob"]]]]);
    await quiet(a, b, c);
    await save(b, "dave");
    await settle(a, b, c);
    for (const replica of [a, b, c]) expect(await readers(replica)).toEqual([["alice", "dave"], []]);
  });
});
