// Joining, and one clock with two contents, on the engine with random
// programs: replicas that sync, purge, crash and restart; old files put back,
// noticed by their bookmark or not (then the replica is written on under its old
// identity); and replicas that went on joining the others again. What every
// version was really made from is written down here as the programs run, on
// its own, since a replica written on unnoticed makes clocks that say otherwise.
//
//   c. every edit made on a replica that went on after it went back is, on every
//      replica, in the document, in a conflict, or built on by a later version;
//      or it waits as a suspect for a person
//   d. replicas that have synced hold the same, or each shows the difference
//   e. a join never makes a replica stale that wasn't
//   f. a deletion that everyone had, and that was purged, doesn't come undone
//      (in programs where every file that went back was noticed)
//
// CROMDB_JOIN_RUNS sets how many programs run (250 if unset).
//
// Each rule in the engine is also left out, to show the properties notice.

import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { Bookmark } from "../src/bookmark.js";
import type { Database } from "../src/database.js";
import type { DocumentEnvelope } from "../src/envelope.js";
import { CromDBError } from "../src/errors.js";
import { sameVersion } from "../src/recovery.js";
import { Session } from "../src/session.js";
import { canonicalString } from "../src/vector-clock.js";
import { TestAdapter } from "./helpers.js";
import { restartIds } from "./model/ids.js";
import { recoveryRuns } from "./model/programs.js";
import { findsFailure } from "./model/search.js";

vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  const { uuid } = await import("./model/ids.js");
  return { ...crypto, randomUUID: process.env["CROMDB_EXPLORE"] === "1" ? crypto.randomUUID : uuid };
});

const HOUR = 3_600_000;
const START = Date.parse("2026-01-01T00:00:00.000Z");
const DAYS = 2;
const admin = Session.withId("admin");

type Command =
  | { readonly op: "create" | "purge" | "copy" | "restart" | "decide"; readonly r: number; readonly pick: number }
  | { readonly op: "edit" | "delete" | "resolve"; readonly r: number; readonly pick: number }
  | { readonly op: "putBack"; readonly r: number; readonly pick: number; readonly noticed: boolean }
  | { readonly op: "pull" | "join"; readonly r: number; readonly x: number }
  | { readonly op: "wait"; readonly hours: number };

interface Faults {
  /** A join takes the identity by hand: nothing is checked, or written down about the old one. */
  readonly unchecked?: boolean;
  /** A join claims to hold all that the giver holds. */
  readonly overstated?: boolean;
  /** A version with a clock known here is taken for the same version. */
  readonly clockAlone?: boolean;
  /** An old file goes on under its old identity, noticed or not. */
  readonly oldIdentity?: boolean;
}

interface Replica {
  storage: TestAdapter;
  db: Database;
  bookmark: Bookmark;
  /** It went on after it went back, and hasn't joined yet. */
  alone: boolean;
  /** It went back and went on under its old identity, though its bookmark told (planted). */
  sameIdentity?: boolean;
}

class World {
  readonly replicas: Replica[] = [];
  readonly copies: { storage: TestAdapter; alone: boolean }[][] = [];
  readonly problems: string[] = [];
  readonly counts = { joined: 0, tooOld: 0, forkedJoin: 0, unnoticed: 0, introduced: 0, clashes: 0, c: 0, f: 0 };
  /** What each version was made from, itself left out. */
  readonly #from = new Map<string, Set<string>>();
  /** The versions written on a replica that went on: c is about these. */
  readonly #afterwards = new Map<string, string>();
  /** Identities that two storages wrote under. */
  readonly #forked = new Set<string>();
  /** The deletions each replica's present storage purged: [document, deletion]. */
  readonly #purged = new Map<Replica, [string, string][]>();
  /** What a person dropped, or chose between. */
  readonly #decided = new Set<string>();
  readonly #made: TestAdapter[] = [];
  #time = START;
  #tags = 0;
  readonly #now = (): Date => new Date((this.#time += 1000));

  constructor(readonly faults: Faults) {}

  close(): void {
    for (const storage of this.#made) storage.close();
  }

  #keep(storage: TestAdapter): TestAdapter {
    this.#made.push(storage);
    if (this.faults.clockAlone === true) storage.putSuspect = undefined;
    return storage;
  }

  #open(storage: TestAdapter, options: Parameters<Session["openDatabase"]>[1] = {}): Promise<Database> {
    return admin.openDatabase(storage, { now: this.#now, ...options });
  }

  async start(count: number): Promise<void> {
    for (let r = 0; r < count; r++) {
      const storage = this.#keep(new TestAdapter());
      const first = this.replicas[0]?.db;
      const db = await this.#open(storage, first === undefined ? {} : { replicaOf: await first.registerReplica() });
      if (first === undefined) await db.saveSettings({ purgeAfterDays: DAYS });
      this.replicas.push({ storage, db, bookmark: await db.bookmark(), alone: false });
      this.copies.push([]);
      if (first !== undefined) await db.pullFrom(first);
    }
    for (const replica of this.replicas) for (const other of this.replicas) if (replica !== other) await replica.db.pullFrom(other.db);
  }

  #replica(r: number): Replica {
    return this.replicas[r % this.replicas.length] as Replica;
  }

  tagOf(row: DocumentEnvelope): string {
    return row.deleted ? `gone ${row.conflictOf ?? row.id} ${canonicalString(row.vectorClock)}` : String(row.content["w"]);
  }

  rows({ storage }: Replica): DocumentEnvelope[] {
    return storage.allDocuments().filter((row) => row.kind === "document");
  }

  #rowsOf(replica: Replica, id: string): DocumentEnvelope[] {
    return this.rows(replica).filter((row) => row.id === id || row.conflictOf === id);
  }

  pending({ storage }: Replica): { id: string; tag: string; version: DocumentEnvelope }[] {
    return (storage.inner.suspects("pending", undefined, 1e6) ?? []).map((suspect) => {
      const version = suspect.version as DocumentEnvelope;
      return { id: suspect.primaryId, tag: this.tagOf(version), version };
    });
  }

  /** Writes down what a version just written was made from. */
  #wrote(replica: Replica, id: string, tag: string, made: readonly string[]): void {
    const all = this.#from.get(tag) ?? new Set<string>();
    for (const from of made) {
      all.add(from);
      for (const earlier of this.#from.get(from) ?? []) all.add(earlier);
    }
    all.delete(tag);
    this.#from.set(tag, all);
    if ((replica.alone || replica.sameIdentity === true) && !this.#forked.has(replica.db.instanceId)) this.#afterwards.set(tag, id);
  }

  /** Runs work, unless this replica takes no writes now, or the pull is refused. */
  async #try(work: () => Promise<unknown>): Promise<string> {
    try {
      await work();
      return "ok";
    } catch (error) {
      if (error instanceof CromDBError && ["STALE_REPLICA", "READ_ONLY", "REWIND_DETECTED", "SYNC_MISMATCH"].includes(error.code)) return error.code;
      throw error;
    }
  }

  async #bookmark(replica: Replica): Promise<void> {
    replica.bookmark = await replica.db.bookmark();
  }

  async pull(y: Replica, x: Replica): Promise<string> {
    if (y === x) return "skipped";
    await this.#bookmark(x);
    return this.#try(async () => {
      // As servers do: these are the replicas in use, so one that y hasn't heard of is introduced by its own hello.
      if (!x.alone && (await y.db.introducePeer(await x.db.syncHello()))) this.counts.introduced++;
      return y.db.pullFrom(x.db);
    });
  }

  async run(command: Command): Promise<void> {
    this.#time += HOUR;
    if (command.op === "wait") {
      this.#time += command.hours * HOUR;
      return;
    }
    const replica = this.#replica(command.r);
    const { db } = replica;
    switch (command.op) {
      case "create": {
        const w = `w${this.#tags++}`;
        await this.#try(async () => this.#wrote(replica, (await db.create({ w }, { readers: ["*"], writers: ["*"] })).id, w, []));
        return;
      }
      case "edit":
      case "delete":
      case "resolve": {
        const docs = replica.storage.liveDocuments();
        const id = docs[command.pick % Math.max(1, docs.length)]?.id;
        const doc = id === undefined ? undefined : await db.get<{ w: string }>(id);
        if (doc === undefined || id === undefined) return;
        const versions = this.#rowsOf(replica, id);
        const base = versions.filter((row) => row.id === id).map((row) => this.tagOf(row));
        const w = `w${this.#tags++}`;
        await this.#try(async () => {
          if (command.op === "edit") {
            doc.content = { w };
            await doc.save();
            this.#wrote(replica, id, w, base);
          } else if (command.op === "delete") {
            const held = new Set(versions.map((row) => this.tagOf(row)));
            await doc.delete();
            for (const row of this.#rowsOf(replica, id)) if (row.deleted && !held.has(this.tagOf(row))) this.#wrote(replica, id, this.tagOf(row), base);
            // With no other version live, the deletion is the primary; with one, a conflict row holds it.
          } else {
            const conflict = await doc.conflict();
            if (conflict === undefined) return;
            await conflict.resolveWithContent({ content: { w } });
            this.#wrote(replica, id, w, versions.map((row) => this.tagOf(row)));
          }
        });
        return;
      }
      case "purge": {
        const ends = this.rows(replica).filter((row) => row.deleted && row.conflictOf === undefined);
        await this.#try(() => db.purge());
        const left = new Set(this.rows(replica).map((row) => row.id));
        const gone = ends.filter((row) => !left.has(row.id)).map((row): [string, string] => [row.id, this.tagOf(row)]);
        // Alone for longer than the purge age, like any replica that was away too long: its own deletions go unheard.
        if (replica.alone) for (const [, end] of gone) for (const tag of [...this.#afterwards.keys()]) if (this.#builtOn(end, tag)) this.#afterwards.delete(tag);
        this.#purged.set(replica, [...(this.#purged.get(replica) ?? []), ...gone]);
        return;
      }
      case "copy":
        this.copies[command.r % this.replicas.length]?.push({ storage: this.#keep(replica.storage.rawCopy()), alone: replica.alone });
        return;
      case "restart": {
        const storage = this.#keep(replica.storage.rawCopy());
        const { bookmark } = replica;
        replica.db = await this.#open(storage, { bookmark });
        replica.storage = storage;
        return;
      }
      case "decide": {
        const suspects = await db.suspects<{ w: string }>({ limit: 1000 });
        const suspect = suspects[command.pick % Math.max(1, suspects.length)];
        if (suspect === undefined) return;
        const id = suspect.documentId;
        const here = this.#rowsOf(replica, id).map((row) => this.tagOf(row));
        const waiting = this.pending(replica).filter((one) => one.id === id).map((one) => one.tag);
        const w = `w${this.#tags++}`;
        await this.#try(async () => {
          if (command.pick % 2 === 0 && !suspect.document.deleted) {
            await suspect.acceptWithContent({ content: { w }, ...(suspect.current === undefined ? {} : { ifVersion: suspect.current }) });
            this.#wrote(replica, id, w, [...here, ...waiting]);
          } else {
            const tag = this.tagOf(this.pending(replica).find((one) => one.id === id && canonicalString(one.version.vectorClock) === canonicalString(suspect.document.vectorClock))?.version as DocumentEnvelope);
            await suspect.discard();
            this.#decided.add(tag);
          }
        });
        return;
      }
      case "putBack": {
        const copies = this.copies[command.r % this.replicas.length] ?? [];
        const copy = command.pick % 3 > 0 ? copies.at(-1) : copies[command.pick % Math.max(1, copies.length)];
        if (copy === undefined) return;
        const storage = this.#keep(copy.storage.rawCopy());
        const was = storage.getLocal("instanceId") as string;
        if (was !== replica.db.instanceId) return;
        this.#purged.delete(replica);
        this.#leave(replica);
        if (!command.noticed || this.faults.oldIdentity === true) {
          this.counts.unnoticed++;
          if (command.noticed) replica.sameIdentity = true;
          else this.#forked.add(was);
          replica.db = await this.#open(storage);
          replica.storage = storage;
          await this.#bookmark(replica);
          return;
        }
        const { bookmark } = replica;
        replica.db = await this.#open(storage, { bookmark }).catch(async (error: CromDBError) => {
          if (error.code !== "REWIND_DETECTED") throw error;
          replica.alone = true;
          return this.#open(storage, { bookmark, adopt: true });
        });
        replica.storage = storage;
        await this.#bookmark(replica);
        return;
      }
      case "pull":
        await this.pull(replica, this.#replica(command.x));
        return;
      case "join":
        if (replica.alone) await this.join(replica, this.#replica(command.x));
        return;
    }
  }

  /** A storage put aside for good: what only it held went with it, as with any file replaced by an older one. */
  #leave(replica: Replica): void {
    const others = this.replicas.filter((other) => other !== replica);
    const held = new Set(others.flatMap((other) => [...this.rows(other).map((row) => this.tagOf(row)), ...this.pending(other).map((one) => one.tag)]));
    const kept = [...held, ...this.#decided];
    for (const tag of [...this.#afterwards.keys()]) if (!kept.some((other) => this.#builtOn(other, tag))) this.#afterwards.delete(tag);
  }

  #builtOn(later: string, tag: string): boolean {
    return later === tag || this.#from.get(later)?.has(tag) === true;
  }

  usable({ storage }: Replica): boolean {
    return ["stale", "rewound", "retired"].every((key) => (storage.getLocal(key) ?? "") === "");
  }

  async join(replica: Replica, giver: Replica): Promise<void> {
    if (giver === replica || giver.alone || !this.usable(giver)) return;
    const ticket = await giver.db.registerReplica();
    const peer = await giver.db.syncHello();
    if (this.faults.unchecked === true || this.faults.overstated === true) {
      const own = ticket.documents.find((row) => row.content["instanceId"] === ticket.instanceId) as DocumentEnvelope;
      replica.storage.putDocument(own);
      replica.storage.setLocal("instanceId", ticket.instanceId);
      replica.storage.setLocal("stale", "");
      replica.storage.setLocal("rewound", "");
      replica.storage.setLocal("retired", "");
      if (this.faults.overstated === true) replica.storage.setLocal("knowledge", JSON.stringify({ ...peer.knowledge, [peer.instanceId]: peer.lastSeq }));
      replica.db = await this.#open(replica.storage);
    } else {
      const before = JSON.stringify([replica.storage.allDocuments(), replica.storage.lastSeq(), replica.storage.getLocal("instanceId")]);
      const outcome = await this.#try(async () => void (replica.db = await this.#open(replica.storage, { adopt: true, replicaOf: ticket, peer })));
      if (outcome !== "ok") {
        if (outcome === "STALE_REPLICA") this.counts.tooOld++;
        else this.counts.forkedJoin++;
        if (JSON.stringify([replica.storage.allDocuments(), replica.storage.lastSeq(), replica.storage.getLocal("instanceId")]) !== before) this.problems.push("a refused join wrote something");
        await this.replace(replica, giver, ticket);
        return;
      }
    }
    this.counts.joined++;
    replica.alone = false;
    await this.#bookmark(replica);
    const healthy = this.replicas.filter((other) => other !== replica && !other.alone && this.usable(other) && this.#current(other, giver));
    await this.pull(giver, replica);
    await this.pull(replica, giver);
    for (const other of healthy) {
      await this.pull(other, giver);
      await this.pull(other, replica);
      if ((other.storage.getLocal("stale") ?? "") !== "") this.problems.push("e: a join made a healthy replica stale");
    }
  }

  /** Whether other has all the giver may have purged: then only the join can make it stale. */
  #current(other: Replica, giver: Replica): boolean {
    const read = (storage: TestAdapter, key: string) => JSON.parse(storage.getLocal(key) || "{}") as Record<string, number>;
    const knowledge = read(other.storage, "knowledge");
    return Object.entries(read(giver.storage, "horizons")).every(([id, seq]) => id === other.db.instanceId || (knowledge[id] ?? 0) >= seq);
  }

  /** The way for a replica that can't join: a new replica from the ticket, and the old one recovered from. */
  async replace(replica: Replica, giver: Replica, ticket: Awaited<ReturnType<Database["registerReplica"]>>): Promise<void> {
    const old = replica.storage;
    this.#purged.delete(replica);
    const storage = this.#keep(new TestAdapter());
    const db = await this.#open(storage, { replicaOf: ticket });
    await this.#try(() => db.pullFrom(giver.db));
    if (this.faults.clockAlone !== true) await db.recover(old);
    Object.assign(replica, { storage, db, alone: false, bookmark: await db.bookmark() });
  }

  /** Everyone back together: what can't sync joins, or is replaced; then everything syncs. */
  async heal(): Promise<void> {
    for (let round = 0; round < 4; round++) {
      for (const y of this.replicas) for (const x of this.replicas) await this.pull(y, x);
      const hub = this.replicas.find((replica) => !replica.alone && this.usable(replica));
      if (hub === undefined) return;
      for (const replica of this.replicas) {
        if (replica === hub) continue;
        const syncs = !replica.alone && this.usable(replica) && (await this.pull(replica, hub)) === "ok" && (await this.pull(hub, replica)) === "ok";
        // The pull may show that the hub itself went back: another one next round.
        if (syncs || !this.usable(hub)) continue;
        if (replica.alone) await this.join(replica, hub);
        else await this.replace(replica, hub, await hub.db.registerReplica());
      }
    }
  }

  /** c and d, once everything has synced. */
  check(): string[] {
    const found = [...this.problems];
    const together = this.replicas.filter((replica) => !replica.alone && this.usable(replica));
    const suspects = new Set(this.replicas.flatMap((replica) => this.pending(replica).map((one) => one.tag)));
    const ends = [...this.#from].filter(([tag]) => tag.startsWith("gone "));
    for (const [tag, id] of this.#afterwards) {
      this.counts.c++;
      const builtOn = (other: string) => this.#builtOn(other, tag);
      if ([...suspects, ...this.#decided].some(builtOn)) continue;
      for (const [r, replica] of together.entries()) {
        const rows = this.#rowsOf(replica, id);
        // A purge took the document: some deletion of it had seen this version.
        const purged = rows.length === 0 && ends.some(([gone]) => gone.startsWith(`gone ${id} `) && builtOn(gone));
        if (!purged && !rows.some((row) => builtOn(this.tagOf(row)))) found.push(`c: ${tag}, written after the file went back, is nowhere on ${r}`);
      }
    }
    const [first, ...rest] = together;
    if (first === undefined) return found;
    for (const other of rest) {
      const live = (replica: Replica) => {
        const rows = this.rows(replica);
        return new Set(rows.filter((row) => row.conflictOf !== undefined || !row.deleted || rows.some((one) => one.conflictOf === row.id)).map((row) => row.conflictOf ?? row.id));
      };
      for (const id of new Set([...live(first), ...live(other)])) {
        const [mine, theirs] = [this.#rowsOf(first, id), this.#rowsOf(other, id)];
        const lacks = (rows: DocumentEnvelope[], from: DocumentEnvelope[], replica: Replica) =>
          from.some((row) => !rows.some((one) => sameVersion(one, row)) && !this.pending(replica).some((one) => one.id === id && sameVersion(one.version, row)));
        if (mine.length !== theirs.length || lacks(mine, theirs, first) || lacks(theirs, mine, other)) found.push(`d: two replicas differ in ${id}, and don't show it`);
        else if (mine.some((row) => !theirs.some((one) => sameVersion(one, row)))) this.counts.clashes++;
      }
    }
    return found;
  }

  /** f, once everything has synced. */
  comeBack(): string[] {
    if (this.#forked.size > 0) return [];
    const found: string[] = [];
    for (const [id, end] of [...this.#purged.values()].flat()) {
      this.counts.f++;
      for (const replica of this.replicas.filter((one) => !one.alone && this.usable(one))) {
        for (const row of this.#rowsOf(replica, id)) if (!row.deleted && this.#from.get(end)?.has(this.tagOf(row)) === true) found.push(`f: ${id} is back after its deletion`);
      }
    }
    return found;
  }
}

const r = fc.nat({ max: 3 });
const pick = fc.nat({ max: 1000 });
const work = (maxLength: number) =>
  fc.array(
    fc.oneof(
      { weight: 3, arbitrary: fc.record({ op: fc.constant("create" as const), r, pick }) },
      { weight: 8, arbitrary: fc.record({ op: fc.constant("edit" as const), r, pick }) },
      { weight: 3, arbitrary: fc.record({ op: fc.constantFrom("delete" as const, "resolve" as const), r, pick }) },
      { weight: 9, arbitrary: fc.record({ op: fc.constant("pull" as const), r, x: r }) },
      { weight: 3, arbitrary: fc.record({ op: fc.constantFrom("purge" as const, "restart" as const, "decide" as const), r, pick }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constantFrom("copy" as const, "copy" as const), r, pick }) },
      { weight: 1, arbitrary: fc.record({ op: fc.constant("putBack" as const), r, pick, noticed: fc.boolean() }) },
      { weight: 2, arbitrary: fc.record({ op: fc.constant("join" as const), r, x: r }) },
      { weight: 2, arbitrary: fc.record({ op: fc.constant("wait" as const), hours: fc.integer({ min: 1, max: 60 }) }) },
    ),
    { maxLength, size: "max" },
  );
/** Copy, work, the copy put back, work on it and elsewhere, join: with anything in between. */
const round = fc
  .tuple(r, r, pick, fc.integer({ min: 0, max: 5 }), work(8), work(14), work(14))
  .map(([one, x, n, chance, before, during, after]): Command[] => [
    ...before,
    { op: "copy", r: one, pick: n },
    ...during,
    { op: "edit", r: one, pick: n },
    { op: "pull", r: one + 1, x: one },
    { op: "putBack", r: one, pick: n, noticed: chance > 0 },
    { op: "edit", r: one, pick: n },
    ...after,
    { op: "join", r: one, x },
  ]);
const commands = fc.tuple(work(12), fc.array(round, { minLength: 1, maxLength: 3, size: "max" }), work(8)).map(([first, rounds, last]): Command[] => [...first, ...rounds.flat(), ...last]);
const arbitrary = fc.tuple(fc.integer({ min: 3, max: 4 }), commands);

async function problems([count, program]: [number, Command[]], faults: Faults, totals?: World["counts"]): Promise<string[]> {
  restartIds();
  const world = new World(faults);
  try {
    await world.start(count);
    for (const command of program) await world.run(command);
    await world.heal();
    const found = [...world.check(), ...world.comeBack()];
    if (totals !== undefined) for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += world.counts[key];
    return found;
  } finally {
    world.close();
  }
}

describe("replicas that went back and join again, with random programs", () => {
  it("every edit made after going back is kept or shown, replicas hold the same or show the difference, and no healthy one goes stale", async () => {
    const totals = { joined: 0, tooOld: 0, forkedJoin: 0, unnoticed: 0, introduced: 0, clashes: 0, c: 0, f: 0 };
    await fc.assert(
      fc.property(arbitrary, async (program) => {
        expect(await problems(program, {}, totals)).toEqual([]);
      }),
      recoveryRuns(Number(process.env["CROMDB_JOIN_RUNS"] ?? 250), 20261230),
    );
    // The programs do reach every case.
    const { forkedJoin: _rare, ...common } = totals;
    expect(Math.min(...Object.values(common))).toBeGreaterThan(0);
  }, 900_000);

  // Too many steps in one order for random programs: a deletion everyone had
  // is purged, and then the file of one goes back to before it.
  const purgedMeanwhile: Command[] = [
    { op: "create", r: 0, pick: 0 },
    { op: "pull", r: 1, x: 0 },
    { op: "pull", r: 2, x: 0 },
    { op: "copy", r: 0, pick: 0 },
    { op: "delete", r: 1, pick: 0 },
    ...[1, 2].flatMap(() => [0, 1, 2].flatMap((y) => [0, 1, 2].filter((x) => x !== y).map((x) => ({ op: "pull" as const, r: y, x })))),
    { op: "wait", hours: 60 },
    { op: "create", r: 0, pick: 0 },
    ...[1, 2].flatMap(() => [0, 1, 2].flatMap((y) => [0, 1, 2].filter((x) => x !== y).map((x) => ({ op: "pull" as const, r: y, x })))),
    { op: "purge", r: 1, pick: 0 },
    { op: "purge", r: 2, pick: 0 },
    { op: "putBack", r: 0, pick: 1, noticed: true },
    { op: "join", r: 0, x: 1 },
  ];

  it("keeps a purged deletion when a file from before it joins, and notices a join that doesn't (planted)", async () => {
    const totals = { joined: 0, tooOld: 0, forkedJoin: 0, unnoticed: 0, introduced: 0, clashes: 0, c: 0, f: 0 };
    expect(await problems([3, purgedMeanwhile], {}, totals)).toEqual([]);
    expect(totals).toMatchObject({ joined: 0, tooOld: 1, f: 2 });
    expect((await problems([3, purgedMeanwhile], { overstated: true })).map((problem) => problem.slice(0, 2))).toContain("f:");
  });

  it.each([
    ["a join that checks nothing and writes nothing down", { unchecked: true }, "e:"],
    ["a join that claims to hold all the giver holds", { overstated: true }, "e:"],
    ["one clock taken for one version", { clockAlone: true }, "d:"],
    ["an old file that goes on under its old identity", { oldIdentity: true }, "c:"],
  ] as const)("notices %s (planted)", async (_name, faults, expected) => {
    const found = await findsFailure(
      fc.property(arbitrary, async (program) => !(await problems(program, faults).catch(() => [] as string[])).some((problem) => problem.startsWith(expected))),
      { ...recoveryRuns(1000, 7), endOnFailure: true },
    );
    expect(found).toBe(true);
  }, 900_000);
});
