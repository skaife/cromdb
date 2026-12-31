// Bookmarks and late suspects, one behaviour at a time. The random programs
// are in bookmark-engine.test.ts.

import { mkdtempSync, copyFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bookmark } from "../src/bookmark.js";
import type { Database } from "../src/database.js";
import { DAY_MS } from "../src/purge.js";
import { Session } from "../src/session.js";
import { inspectDatabase } from "../src/index.js";
import { SqliteAdapter } from "../src/storage/sqlite-adapter.js";
import { TestAdapter, expectCode } from "./helpers.js";

const alice = Session.withId("alice");
let time: number;
const now = (): Date => new Date((time += 1000));
let directory: string;
let open: { close(): void }[];

beforeEach(() => {
  time = Date.parse("2026-03-01T00:00:00.000Z");
  directory = mkdtempSync(join(tmpdir(), "cromdb-bookmark-"));
  open = [];
});

afterEach(() => {
  for (const adapter of open) {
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
  open.push(adapter);
  return adapter;
}

function copyOf(adapter: TestAdapter): TestAdapter {
  const copy = adapter.rawCopy();
  open.push(copy);
  return copy;
}

const opened = (adapter: TestAdapter | SqliteAdapter, bookmark?: unknown): Promise<Database> =>
  alice.openDatabase(adapter, { now, ...(bookmark === undefined ? {} : { bookmark: bookmark as Bookmark }) });

async function edit(db: Database, id: string, n: number): Promise<void> {
  const doc = await db.get<{ n: number }>(id);
  if (doc === undefined) throw new Error("no such document");
  doc.content = { n };
  await doc.save();
}

describe("a bookmark", () => {
  it("says where the change log is, as plain JSON, and lets the same storage or a later one open", async () => {
    const adapter = memory();
    const db = await opened(adapter);
    const bookmark = await db.bookmark();
    expect(bookmark).toEqual({ instanceId: db.instanceId, seq: adapter.lastSeq(), entry: expect.stringMatching(/^[\w-]{43}$/) });
    expect(Object.isFrozen(bookmark)).toBe(true);
    const kept: unknown = JSON.parse(JSON.stringify(bookmark));
    await expect(opened(copyOf(adapter), kept)).resolves.toBeDefined();
    await db.create({ n: 1 });
    await expect(opened(copyOf(adapter), kept)).resolves.toBeDefined();
  });

  it("refuses an old file put in its place, and writes nothing to it", async () => {
    const path = join(directory, "live.cromdb");
    const live = SqliteAdapter.open(path);
    const db = await opened(live);
    const { id } = await db.create({ n: 1 });
    live.close();
    copyFileSync(path, join(directory, "old.cromdb"));
    const again = SqliteAdapter.open(path);
    const later = await opened(again);
    await edit(later, id, 2);
    const bookmark = await later.bookmark();
    again.close();

    const bytes = readFileSync(join(directory, "old.cromdb"));
    const old = SqliteAdapter.open(join(directory, "old.cromdb"));
    open.push(old);
    const seq = old.lastSeq();
    await expectCode(opened(old, bookmark), "REWIND_DETECTED");
    expect([old.lastSeq(), old.getLocal("rewound")]).toEqual([seq, undefined]);
    old.close();
    expect(readFileSync(join(directory, "old.cromdb")).equals(bytes)).toBe(true);
  });

  // Two lines of one log: a replica goes back unseen within what no bookmark
  // names, is written on past the other line's end, and then a file from the
  // other line is put back.
  async function otherLine(): Promise<{ other: TestAdapter; bookmark: Bookmark }> {
    const adapter = memory();
    const db = await opened(adapter);
    const { id } = await db.create({ n: 1 });
    const fork = copyOf(adapter);
    await edit(db, id, 2);
    await edit(db, id, 3);
    const forked = await opened(fork);
    await edit(forked, id, 20);
    return { other: adapter, bookmark: await forked.bookmark() };
  }

  it("refuses a replica that is further on but went another way, by the entry", async () => {
    const { other, bookmark } = await otherLine();
    expect(other.lastSeq()).toBeGreaterThan(bookmark.seq);
    await expectCode(opened(other, bookmark), "REWIND_DETECTED");
  });

  it("only comparing the position would let it through (planted)", async () => {
    const { other, bookmark } = await otherLine();
    await expect(opened(other, { ...bookmark, entry: null })).resolves.toBeDefined();
  });

  it("matches after a purge removed the entry it names, compact included", async () => {
    const path = join(directory, "purged.cromdb");
    const adapter = SqliteAdapter.open(path);
    open.push(adapter);
    const db = await opened(adapter);
    const { id } = await db.create({ n: 1 });
    await (await db.get(id))?.delete();
    const bookmark = await db.bookmark();
    time += 91 * DAY_MS;
    expect((await db.purge()).tombstones).toBe(1);
    adapter.compact();
    expect(adapter.changeAt(bookmark.seq)).toBeUndefined();
    await expect(opened(adapter, bookmark)).resolves.toBeDefined();
    // Made after the purge, it has no entry to name.
    const after = await db.bookmark();
    expect(after).toEqual({ instanceId: db.instanceId, seq: bookmark.seq, entry: null });
    await expect(opened(adapter, after)).resolves.toBeDefined();
  });

  it("refuses an empty storage, making no database in it, and a storage with another identity", async () => {
    const first = memory();
    const db = await opened(first);
    const bookmark = await db.bookmark();
    const empty = memory();
    await expectCode(opened(empty, bookmark), "REWIND_DETECTED");
    expect(empty.isEmpty()).toBe(true);
    const replica = memory();
    await alice.openDatabase(replica, { now, replicaOf: await db.registerReplica() });
    await expectCode(opened(replica, bookmark), "REWIND_DETECTED");
  });

  it("isn't compared with a storage that takes no writes: a backup still opens to be read", async () => {
    const adapter = memory();
    const db = await opened(adapter);
    await db.create({ n: 1 });
    const backup = memory();
    await db.backup(backup);
    expect((await (await opened(backup, await db.bookmark())).syncState()).backupOf).toBe(db.instanceId);
  });

  it("is refused when malformed, and with options for storages that weren't open before", async () => {
    const adapter = memory();
    const db = await opened(adapter);
    const good = await db.bookmark();
    for (const bad of [null, "x", [], {}, { ...good, instanceId: "x" }, { ...good, seq: -1 }, { ...good, seq: 1.5 }, { ...good, entry: "" }, { instanceId: good.instanceId, seq: 1 }, Object.create(good)]) {
      await expect(opened(adapter, bad), JSON.stringify(bad)).rejects.toThrow(TypeError);
    }
    const ticket = await db.registerReplica();
    await expect(alice.openDatabase(memory(), { now, replicaOf: ticket, bookmark: good })).rejects.toThrow(TypeError);
    await expect(alice.openDatabase(memory(), { now, replicaName: "New", bookmark: good })).rejects.toThrow(TypeError);
    // A storage that didn't go back isn't one to adopt.
    await expectCode(alice.openDatabase(adapter, { now, adopt: true, bookmark: good }), "NOT_SUPPORTED");
  });

  it("is read by anyone the database admits, and nobody else", async () => {
    const adapter = memory();
    const db = await opened(adapter);
    await expectCode(Session.withId("bob").openDatabase(adapter, { now }), "ACCESS_DENIED");
    const acl = await db.getAcl();
    acl.readers = [...acl.readers, "bob"];
    await acl.save();
    const bob = await Session.withId("bob").openDatabase(adapter, { now });
    expect(await bob.bookmark()).toEqual(await db.bookmark());
  });

  // Why the bookmark has to be kept before others see the changes: a replica
  // put back from after the bookmark passes, and is written on.
  async function backWithinTheBookmark(savedBeforeSync: boolean): Promise<{ refused: boolean; same: boolean }> {
    const adapter = memory();
    const a = await opened(adapter);
    const { id } = await a.create({ n: 1 });
    const b = await alice.openDatabase(memory(), { now, replicaOf: await a.registerReplica() });
    await b.pullFrom(a);
    await a.pullFrom(b);
    let bookmark = await a.bookmark();
    const copy = copyOf(adapter);
    await edit(a, id, 2);
    if (savedBeforeSync) bookmark = await a.bookmark();
    await b.pullFrom(a);
    try {
      const back = await opened(copy, bookmark);
      await edit(back, id, 3);
      await b.pullFrom(back).catch(() => undefined);
      return { refused: false, same: (await b.get<{ n: number }>(id))?.content.n === (await back.get<{ n: number }>(id))?.content.n };
    } catch {
      return { refused: true, same: true };
    }
  }

  it("catches a file put back from before a sync, when it was kept before the sync", async () => {
    expect(await backWithinTheBookmark(true)).toEqual({ refused: true, same: true });
  });

  it("kept only after the sync, the file passes and the replicas end different (planted)", async () => {
    expect(await backWithinTheBookmark(false)).toEqual({ refused: false, same: false });
  });
});

const adopted = (adapter: TestAdapter, bookmark: Bookmark): Promise<Database> => alice.openDatabase(adapter, { now, adopt: true, bookmark });

async function both(x: Database, y: Database): Promise<void> {
  await x.pullFrom(y);
  await y.pullFrom(x);
}

const past = (adapter: TestAdapter): unknown => JSON.parse(adapter.getLocal("pastIdentities") ?? "[]");

describe("an old file opened as a new replica", () => {
  /** a and b in sync; a copy of a; then a edits on, b pulls it, and the old file takes a's place. */
  async function wentBack(options: { purgeable?: boolean } = {}) {
    const live = memory();
    const a = await opened(live);
    const { id } = await a.create({ n: 1 });
    const gone = (await a.create({ n: 0 })).id;
    const bStorage = memory();
    const b = await alice.openDatabase(bStorage, { now, replicaOf: await a.registerReplica() });
    await both(b, a);
    if (options.purgeable === true) await (await a.get(gone))?.delete();
    await both(b, a);
    await both(b, a);
    const copy = copyOf(live);
    await edit(a, id, 2);
    await b.pullFrom(a);
    return { a, b, bStorage, copy, id, gone, bookmark: await a.bookmark() };
  }

  it("keeps its content, takes a new identity, retires the old one, and writes at once", async () => {
    const { a, b, copy, id, bookmark } = await wentBack();
    const end = copy.lastSeq();
    await expectCode(opened(copy, bookmark), "REWIND_DETECTED");
    const db = await adopted(copy, bookmark);
    expect(db.instanceId).not.toBe(a.instanceId);
    const statuses = Object.fromEntries((await db.replicas()).map((replica) => [replica.instanceId, [replica.status, replica.introducedBy]]));
    expect(statuses[a.instanceId]?.[0]).toBe("retired");
    expect(statuses[db.instanceId]).toEqual(["active", a.instanceId]);
    await edit(db, id, 11);
    expect(copy.changesSince(end).every((entry) => entry.instanceId !== a.instanceId)).toBe(true);
    // Unknown to the others until it joins them, so nothing is skipped.
    await expectCode(b.pullFrom(db), "SYNC_MISMATCH");
    // Its edits are found from its file.
    expect((await b.recover(copy)).suspects).toBe(1);
    expect((await b.suspects<{ n: number }>())[0]?.document.content.n).toBe(11);
  });

  it("stopped before its new bookmark is kept, opens with the old one, without another identity", async () => {
    const { copy, bookmark } = await wentBack();
    const db = await adopted(copy, bookmark);
    const again = await opened(copyOf(copy), bookmark);
    expect(again.instanceId).toBe(db.instanceId);
    // Its own older files are caught by its own bookmark.
    const older = copyOf(copy);
    await db.create({ n: 5 });
    await expectCode(opened(older, await db.bookmark()), "REWIND_DETECTED");
  });

  it("is all or nothing: a stop inside leaves the old file as it was", async () => {
    const { a, copy, bookmark } = await wentBack();
    const before = JSON.stringify([copy.allDocuments(), copy.lastSeq()]);
    for (const fail of ["failAppendChange", "failSetLocal"] as const) {
      copy[fail] = true;
      await expect(adopted(copy, bookmark)).rejects.toThrow();
      copy[fail] = false;
      expect([JSON.stringify([copy.allDocuments(), copy.lastSeq()]), copy.getLocal("instanceId")]).toEqual([before, a.instanceId]);
    }
    await expectCode(opened(copy, bookmark), "REWIND_DETECTED");
  });

  it("needs an admin and a database", async () => {
    const { a, copy, bookmark } = await wentBack();
    await expectCode(Session.withId("bob").openDatabase(copy, { now, adopt: true, bookmark }), "ACCESS_DENIED");
    expect(copy.getLocal("instanceId")).toBe(a.instanceId);
    const empty = memory();
    await expectCode(adopted(empty, bookmark), "REWIND_DETECTED");
    expect(empty.isEmpty()).toBe(true);
  });

  it("holds the old identity's log as far as another replica confirmed it", async () => {
    const { a, copy, bookmark } = await wentBack();
    const confirmed = Number(copy.getLocal("confirmed"));
    expect(confirmed).toBeGreaterThan(0);
    const db = await adopted(copy, bookmark);
    expect((await db.replicas()).find((replica) => replica.instanceId === a.instanceId)?.knownThrough).toBe(confirmed);
    expect(past(copy)).toEqual([{ instanceId: a.instanceId, through: confirmed, forked: false }]);
  });

  it("claims nothing of it once written to after going back", async () => {
    const { a, copy, id, bookmark } = await wentBack();
    const forked = await opened(copy);
    for (let n = 20; n < 30; n++) await edit(forked, id, n);
    const db = await adopted(copy, bookmark);
    expect((await db.replicas()).find((replica) => replica.instanceId === a.instanceId)?.knownThrough).toBe(0);
    expect(past(copy)).toEqual([{ instanceId: a.instanceId, through: 0, forked: true }]);
  });

  /** Takes the identity in b's ticket and keeps the content, by hand, as joining will. */
  async function joinByHand(copy: TestAdapter, b: Database): Promise<Database> {
    const ticket = await b.registerReplica();
    const own = ticket.documents.find((row) => row.content["instanceId"] === ticket.instanceId);
    if (own === undefined) throw new Error("no registration in the ticket");
    copy.putDocument(own);
    copy.setLocal("instanceId", ticket.instanceId);
    return opened(copy);
  }

  it.each([
    ["books a purge of older deletions to the old identity, so replicas that have them aren't stale", false],
    ["booked to the new one, a healthy replica goes stale (planted)", true],
  ] as const)("%s", async (_name, planted) => {
    const { a, b, copy, bookmark } = await wentBack({ purgeable: true });
    const db = await adopted(copy, bookmark);
    if (planted) copy.setLocal("pastIdentities", "[]");
    time += 91 * DAY_MS;
    expect((await db.purge()).tombstones).toBe(1);
    const horizons = JSON.parse(copy.getLocal("horizons") ?? "{}") as Record<string, number>;
    expect(Object.keys(horizons)).toEqual([planted ? db.instanceId : a.instanceId]);
    const joined = await joinByHand(copy, b);
    if (planted) {
      await expectCode(joined.pullFrom(b), "STALE_REPLICA");
      await expectCode(b.pullFrom(joined), "STALE_REPLICA");
    } else await both(joined, b);
    expect((await b.syncState()).stale).toBe(planted);
  });

  it.each([
    ["is still too old when the others purged what it holds: refused, and nothing comes back", false],
    ["said to hold more than it does, brings a purged document back (planted)", true],
  ] as const)("%s", async (_name, planted) => {
    const { a, b, bStorage, copy, gone, bookmark } = await wentBack();
    await (await a.get(gone))?.delete();
    await both(b, a);
    time += 91 * DAY_MS;
    await a.purge();
    await b.purge();
    await b.pullFrom(a);
    expect(bStorage.getDocument(gone)).toBeUndefined();
    await adopted(copy, bookmark);
    if (planted) {
      const hello = await b.syncHello();
      copy.setLocal("knowledge", JSON.stringify({ ...hello.knowledge, [b.instanceId]: hello.lastSeq }));
    }
    const joined = await joinByHand(copy, b);
    if (planted) await b.pullFrom(joined);
    else {
      await expectCode(b.pullFrom(joined), "STALE_REPLICA");
      await expectCode(joined.pullFrom(b), "STALE_REPLICA");
    }
    expect([bStorage.getDocument(gone) !== undefined, (await b.syncState()).stale]).toEqual([planted, false]);
  });
});

describe("a suspect accepted after its document was purged here", () => {
  it("is written under a key of its own, once, and reaches every replica", async () => {
    const adapter = memory();
    const a = await opened(adapter);
    const { id } = await a.create({ n: 1 });
    const old = copyOf(adapter);
    const strayed = await opened(old);
    await edit(strayed, id, 7);
    await (await a.get(id))?.delete();
    time += 91 * DAY_MS;
    expect((await a.purge()).tombstones).toBe(1);

    // The old file is recovered into a new replica that never had the document.
    const fresh = memory();
    const b = await alice.openDatabase(fresh, { now, replicaOf: await a.registerReplica() });
    await b.pullFrom(a);
    expect((await b.recover(old)).suspects).toBe(1);
    const [suspect] = await b.suspects<{ n: number }>();
    expect([suspect?.reason, suspect?.current]).toEqual(["absent", undefined]);
    await suspect?.accept();

    const own = () => Object.entries(fresh.getDocument(id)?.vectorClock ?? {}).filter(([key]) => key.startsWith(b.instanceId));
    const [[key, count] = ["", 0], ...rest] = own();
    expect([key.startsWith(`${b.instanceId}/`), Number(key.slice(37)) > 0, count, rest]).toEqual([true, true, 1, []]);
    // Later saves go on as usual.
    await edit(b, id, 8);
    expect(own().length).toBe(2);
    await a.pullFrom(b);
    await b.pullFrom(a);
    expect([(await a.get<{ n: number }>(id))?.content.n, (await b.get<{ n: number }>(id))?.content.n]).toEqual([8, 8]);
  });
});

describe("inspectDatabase", () => {
  it("says where the change log ends and whether the storage went back, writing nothing", async () => {
    const adapter = memory();
    const db = await opened(adapter);
    const doc = await db.create({ n: 1 });
    const early = copyOf(adapter);
    const forked = copyOf(adapter);
    await db.create({ n: 2 });
    const bookmark = await db.bookmark();
    const plain = inspectDatabase(early);
    expect(plain).toEqual({ databaseId: db.databaseId, instanceId: db.instanceId, level: 4, lastSeq: early.lastSeq(), lastChangeAt: doc.updatedAt.toISOString(), wentBack: null });
    expect(Object.isFrozen(plain)).toBe(true);
    const puts = early.puts.length;
    expect(inspectDatabase(early, bookmark)?.wentBack).toEqual({ why: expect.stringContaining("its change log ends at"), forked: false });
    expect(early.puts).toHaveLength(puts);
    expect(inspectDatabase(adapter, bookmark)?.wentBack).toBeNull();
    // Written to after it went back: at the bookmark's position is another change.
    await (await opened(forked)).create({ n: 3 });
    expect(inspectDatabase(forked, bookmark)?.wentBack).toMatchObject({ forked: true });
  });

  it("gives undefined for empty storage, and refuses what isn't a bookmark", () => {
    expect(inspectDatabase(memory())).toBeUndefined();
    expect(() => inspectDatabase(memory(), { seq: 1 } as unknown as Bookmark)).toThrow(TypeError);
  });
});
