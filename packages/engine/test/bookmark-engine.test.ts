// Bookmarks, on the engine, with random programs: replicas that sync, purge,
// crash and restart at any point, have old files put in their place at any
// moment, and are replaced when one is caught. Whether a file is a good one is
// worked out here on its own, from which replica was taken when. Each rule is
// also taken out, to show the properties would notice.

import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { parseBookmark, type Bookmark } from "../src/bookmark.js";
import { CromDBError } from "../src/errors.js";
import { Session } from "../src/session.js";
import type { TestAdapter } from "./helpers.js";
import { ADMIN, EngineSystem } from "./model/engine-system.js";
import { restartIds } from "./model/ids.js";
import { divergence, heal, recoveryProgramArbitrary, rescue, resurrections, runProgram, type Command, type Outcome } from "./model/programs.js";
import { findsFailure } from "./model/search.js";

// IDs that follow the seed, so a failure's seed and path replay it.
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  const { uuid } = await import("./model/ids.js");
  return { ...crypto, randomUUID: uuid };
});

const START = Date.parse("2026-01-01T00:00:00.000Z");
const DAYS = 2;

/** Rules left out, one at a time. */
interface Faults {
  /** The storage is opened without its bookmark. */
  readonly noBookmark?: boolean;
  /** An entry a purge removed counts as another entry. */
  readonly purgedIsMissing?: boolean;
  /** The bookmark is written before the change it names, and the machine stops in between. */
  readonly aheadOfStorage?: boolean;
}

/**
 * Which log a storage holds, as stretches [line, last position]: a line is
 * one run of writes, and a file that was put back and written on starts
 * another after the stretch it kept.
 */
type Lineage = readonly (readonly [line: number, end: number])[];

const holds = (lineage: Lineage, line: number, seq: number): boolean => lineage.find(([, end]) => seq <= end)?.[0] === line;
const lineAt = (lineage: Lineage, seq: number): number => (lineage.find(([, end]) => seq <= end) ?? [-1])[0];

class BookmarkedSystem extends EngineSystem {
  faults: Faults = {};
  /** A bookmark is saved by itself after every so many commands. */
  saveEvery = 3;
  readonly problems: string[] = [];
  readonly counts = { accepted: 0, refused: 0, adopted: 0, restarts: 0 };
  #lines = 0;
  #steps = 0;
  readonly #lineages: (readonly (readonly [number, number])[])[] = [];
  readonly #copies: Lineage[][] = [];
  /** Each identity an old file took, and the one it had. */
  readonly #tookOver = new Map<string, string>();
  /** Every storage made here, to close at the end. */
  readonly #made: TestAdapter[] = [];
  readonly #saved: ({ readonly mark: Bookmark; readonly line: number } | undefined)[] = [];

  /** Everything the replicas hold is new to the lineages: called once, after create. */
  async start(faults: Faults, saveEvery: number): Promise<void> {
    this.faults = faults;
    this.saveEvery = saveEvery;
    for (let r = 0; r < this.replicaCount; r++) {
      this.#copies.push([]);
      await this.#fresh(r);
    }
  }

  #copy(storage: TestAdapter): TestAdapter {
    const copy = storage.rawCopy();
    this.#made.push(copy);
    return copy;
  }

  override close(): void {
    super.close();
    for (const storage of this.#made) {
      try {
        storage.close();
      } catch {
        // Already closed.
      }
    }
  }

  #storage(r: number): TestAdapter {
    return this.adapters[r] as TestAdapter;
  }

  /** The lineage as it is now: the last stretch grows with the log. */
  #lineage(r: number): Lineage {
    const lineage = this.#lineages[r] as Lineage;
    const [line] = lineage.at(-1) as readonly [number, number];
    return [...lineage.slice(0, -1), [line, this.#storage(r).lastSeq()]];
  }

  async #fresh(r: number): Promise<void> {
    this.#lineages[r] = [[this.#lines++, 0]];
    await this.#save(r);
  }

  async #save(r: number): Promise<void> {
    const db = this.dbs[r];
    if (db === undefined) return;
    // As the app keeps it: JSON, outside the storage.
    const mark = parseBookmark(JSON.parse(JSON.stringify(await db.bookmark())));
    this.#saved[r] = { mark: this.faults.aheadOfStorage === true ? { ...mark, seq: mark.seq + 1, entry: null } : mark, line: lineAt(this.#lineage(r), mark.seq) };
  }

  /** Before others see r's changes: the bookmark names them. */
  async #beforeSync(r: number): Promise<void> {
    await this.#save(r);
  }

  async #step(r: number): Promise<void> {
    if (++this.#steps % this.saveEvery === 0) await this.#save(r);
  }

  /** Opens storage as r with its bookmark, and checks the answer against the lineage. Returns whether it opened. */
  async #open(r: number, storage: TestAdapter, lineage: Lineage, what: string): Promise<boolean> {
    const saved = this.#saved[r] as { mark: Bookmark; line: number };
    const { seq } = saved.mark;
    // A stop between taking a new identity and keeping its bookmark leaves the old one's.
    const takenOver = this.#tookOver.get(storage.getLocal("instanceId") ?? "") === saved.mark.instanceId;
    const good = takenOver || (storage.lastSeq() >= seq && holds(lineage, saved.line, seq));
    const given = saved.mark;
    const flags = ["backup", "rewound", "retired"].some((key) => (storage.getLocal(key) ?? "") !== "");
    const before = this.#copy(storage);
    let opened: boolean;
    try {
      if (this.faults.purgedIsMissing === true && given.entry !== null && storage.changeAt?.(seq) === undefined) {
        throw new CromDBError("REWIND_DETECTED", "planted");
      }
      const db = await Session.withId(ADMIN).openDatabase(storage, { now: () => new Date(this.time), ...(this.faults.noBookmark === true ? {} : { bookmark: given }) });
      opened = true;
      this.adapters[r] = storage;
      this.dbs[r] = db;
      this.#lineages[r] = lineage;
    } catch (error) {
      if (!(error instanceof CromDBError && error.code === "REWIND_DETECTED")) throw error;
      opened = false;
      if (JSON.stringify([storage.allDocuments(), storage.changesSince(0), storage.lastSeq()]) !== JSON.stringify([before.allDocuments(), before.changesSince(0), before.lastSeq()])) {
        this.problems.push(`${what}: refused, but something was written`);
      }
    }
    before.close();
    if (opened && !good && !flags) this.problems.push(`${what}: a file that went back was opened under its old identity`);
    // A restart always finds a good file, whatever the bookmark says.
    if (!opened && (good || what.startsWith("restart"))) this.problems.push(`${what}: a good file was refused`);
    return opened;
  }

  /** The last time a command gave. */
  time = START;

  // ---- what programs call ----

  /** A copy of the file, and then the machine stops and starts again. */
  override fileCopy(r: number): void {
    super.fileCopy(r);
    this.#copies[r]?.push(this.#lineage(r));
  }

  async restart(r: number): Promise<void> {
    this.counts.restarts++;
    const live = this.#storage(r);
    const storage = this.#copy(live);
    if (await this.#open(r, storage, this.#lineage(r), `restart of ${r}`)) live.close();
    else storage.close();
  }

  override async create(r: number, now: number): Promise<{ outcome: Outcome; id?: string }> {
    this.time = now;
    const result = await super.create(r, now);
    await this.#step(r);
    return result;
  }

  override async write(r: number, id: string, deleted: boolean, now: number): Promise<Outcome> {
    this.time = now;
    const outcome = await super.write(r, id, deleted, now);
    await this.#step(r);
    return outcome;
  }

  override async pull(y: number, x: number, now: number): Promise<Outcome> {
    this.time = now;
    await this.#beforeSync(x);
    const outcome = await super.pull(y, x, now);
    await this.#step(y);
    return outcome;
  }

  override async pullSome(y: number, x: number, limit: number, now: number): Promise<Outcome> {
    this.time = now;
    await this.#beforeSync(x);
    const outcome = await super.pullSome(y, x, limit, now);
    await this.#step(y);
    return outcome;
  }

  /** A purge, and half the time the machine stops before the bookmark is written. */
  override async purge(r: number, now: number): Promise<Outcome> {
    this.time = now;
    const outcome = await super.purge(r, now);
    if (this.#steps % 2 === 0) await this.restart(r);
    await this.#step(r);
    return outcome;
  }

  override async reinstance(r: number, x: number, now: number): Promise<Outcome> {
    this.time = now;
    await this.#beforeSync(x);
    const outcome = await super.reinstance(r, x, now);
    if (outcome !== "skipped") await this.#fresh(r);
    return outcome;
  }

  /** The refused old file goes on as a new replica. Its first bookmark isn't kept yet. */
  async #adopt(r: number, storage: TestAdapter): Promise<void> {
    const { mark } = this.#saved[r] as { mark: Bookmark };
    const old = storage.getLocal("instanceId") as string;
    const end = storage.lastSeq();
    const db = await Session.withId(ADMIN).openDatabase(storage, { now: () => new Date(this.time), adopt: true, bookmark: mark });
    if (this.#tookOver.has(db.instanceId) || db.instanceId === old || db.instanceId === mark.instanceId) this.problems.push(`${r} went on under an identity used before`);
    if (storage.changesSince(end).some((entry) => entry.instanceId === old)) this.problems.push(`${r} wrote under its old identity`);
    this.adapters[r] = storage;
    this.dbs[r] = db;
    this.#lineages[r] = [[this.#lines++, 0]];
    if (old === mark.instanceId) this.#tookOver.set(db.instanceId, old);
    else await this.#save(r);
  }

  /** An old file put in place of the live one. Refused: every other time it goes on as a new replica; otherwise r is replaced from the first replica that can, recovering from that file. */
  override async restore(r: number, pick: number, now: number): Promise<Outcome> {
    this.time = now;
    const files = this.files[r] ?? [];
    const index = pick % Math.max(1, files.length);
    const file = files[index];
    if (file === undefined) return "skipped";
    const live = this.#storage(r);
    const liveDb = this.dbs[r];
    const storage = this.#copy(file);
    if (await this.#open(r, storage, this.#forked(this.#copies[r]?.[index] as Lineage), `old file on ${r}`)) {
      this.counts.accepted++;
      this.old[r]?.close();
      this.old[r] = undefined;
      live.close();
      return "ok";
    }
    this.counts.refused++;
    if (this.counts.refused % 2 === 1) {
      this.counts.adopted++;
      this.old[r]?.close();
      this.old[r] = undefined;
      live.close();
      await this.#adopt(r, storage);
      return "ok";
    }
    this.adapters[r] = storage;
    // Read only from here on: recover reads it, and nothing writes to it.
    this.dbs[r] = await Session.withId(ADMIN).openDatabase(this.#copy(storage), { now: () => new Date(this.time) });
    for (let x = 0; x < this.replicaCount; x++) {
      if (x !== r) {
        const outcome = await this.reinstance(r, x, now);
        if (outcome !== "skipped") {
          live.close();
          return outcome;
        }
      }
    }
    // Nobody to replace it from: the live file goes back in place.
    this.adapters[r] = live;
    if (liveDb !== undefined) this.dbs[r] = liveDb;
    storage.close();
    return "skipped";
  }

  /** What a put back file becomes once opened: its own stretches, then a line of its own. */
  #forked(copied: Lineage): Lineage {
    const end = (copied.at(-1) as readonly [number, number])[1];
    return [...copied, [this.#lines++, end]];
  }
}

const programs = (n: number) => recoveryProgramArbitrary({ replicas: n, maxCommands: 50, days: true, maxWaitHours: 96 });
const arbitrary = fc.integer({ min: 3, max: 4 }).chain((n) => fc.tuple(fc.constant(n), programs(n), fc.integer({ min: 1, max: 9 }), fc.integer({ min: 1, max: 5 })));

async function problems(n: number, program: Command[], saveEvery: number, restartEvery: number, faults: Faults, totals?: BookmarkedSystem["counts"]): Promise<string[]> {
  restartIds();
  const system = await BookmarkedSystem.create(n, START, DAYS);
  try {
    await system.start(faults, saveEvery);
    let step = 0;
    const { trace, now } = await runProgram(system, program, START, async () => {
      if (++step % restartEvery === 0) await system.restart(step % n);
    });
    let time = await heal(system, now, n + 1);
    time = await rescue(system, time);
    await heal(system, time, n + 1);
    if (totals !== undefined) {
      totals.accepted += system.counts.accepted;
      totals.refused += system.counts.refused;
      totals.adopted += system.counts.adopted;
      totals.restarts += system.counts.restarts;
    }
    return [...system.problems, ...trace.violations, ...resurrections(trace, n), ...divergence(system)];
  } finally {
    system.close();
  }
}

describe("bookmarks, with random programs", () => {
  it("a file that went back never goes on under its old identity, a good one is never refused, and replicas end the same", async () => {
    const totals = { accepted: 0, refused: 0, adopted: 0, restarts: 0 };
    await fc.assert(
      fc.property(arbitrary, async ([n, program, saveEvery, restartEvery]) => {
        expect(await problems(n, program, saveEvery, restartEvery, {}, totals)).toEqual([]);
      }),
      { numRuns: Number(process.env["CROMDB_BOOKMARK_RUNS"] ?? 150) },
    );
    if (process.env["CROMDB_BOOKMARK_RUNS"] !== undefined) console.log(JSON.stringify(totals));
    // The programs do reach both answers.
    expect(Math.min(...Object.values(totals))).toBeGreaterThan(0);
  }, 900_000);

  // Two more are too rarely wrong to look for here, and have their own cases
  // in bookmark.test.ts: only the position compared, and changes synced
  // before the bookmark names them.
  it.each([
    ["the bookmark not looked at", { noBookmark: true }, "went back"],
    ["a purged entry taken for another one", { purgedIsMissing: true }, "a good file was refused"],
    ["the bookmark written before the change", { aheadOfStorage: true }, "a good file was refused"],
  ] as const)("notices %s (planted)", async (_name, faults, expected) => {
    const found = await findsFailure(
      fc.property(arbitrary, async ([n, program, saveEvery, restartEvery]) => {
        const found = await problems(n, program, saveEvery, restartEvery, faults).catch(() => []);
        return !found.some((problem) => problem.includes(expected));
      }),
      { numRuns: 1000, endOnFailure: true },
    );
    expect(found).toBe(true);
  }, 900_000);
});
