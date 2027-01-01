// The home rules (src/directory/home.ts): the merge of home records, where a
// server stands, and, by simulation, that two servers are never the home at
// once however takeovers and syncs interleave.

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ackFor,
  confirmRecord,
  homeState,
  mergeHomes,
  mergeHomeTwo,
  moveRecord,
  readHomeMark,
  readHomeRecord,
  takeoverRecord,
  type HomeMark,
  type HomeRecord,
} from "../src/directory/home.js";

const record = (generation: number, home: string, kind: HomeRecord["kind"], at: string, on = home): HomeRecord => ({ generation, home, kind, at, by: "test", on });

const arbitraryRecord = fc.record({
  generation: fc.integer({ min: 1, max: 4 }),
  home: fc.constantFrom("a", "b", "c"),
  kind: fc.constantFrom("start", "move", "takeover", "confirm") as fc.Arbitrary<HomeRecord["kind"]>,
  at: fc.integer({ min: 0, max: 5 }).map((n) => `2026-12-01T00:00:0${n}.000Z`),
  by: fc.constant("test"),
  on: fc.constantFrom("a", "b", "c"),
});

describe("home records", () => {
  it("merge the same in any order, and merging one again changes nothing", async () => {
    await fc.assert(
      fc.property(arbitraryRecord, arbitraryRecord, arbitraryRecord, (x, y, z) => {
        expect(mergeHomeTwo(x, y)).toEqual(mergeHomeTwo(y, x));
        expect(mergeHomeTwo(mergeHomeTwo(x, y), z)).toEqual(mergeHomeTwo(x, mergeHomeTwo(y, z)));
        expect(mergeHomeTwo(x, x)).toEqual(x);
      }),
    );
  });

  it("go to the higher generation, then the earlier time, then the lower server", () => {
    const early = record(2, "b", "takeover", "2026-12-01T00:00:01.000Z");
    const late = record(2, "c", "takeover", "2026-12-01T00:00:02.000Z");
    expect(mergeHomes([late, early])).toBe(early);
    expect(mergeHomes([early, record(3, "c", "confirm", "2026-12-01T00:00:00.000Z")]).home).toBe("c");
    const tie = record(2, "c", "takeover", early.at);
    expect(mergeHomes([tie, early])).toBe(early);
  });

  it("are written one generation on by a move, a takeover and a confirmation", () => {
    const start = record(1, "a", "start", "2026-12-01T00:00:00.000Z");
    expect(moveRecord(start, "b", "p", "a", "t")).toEqual({ generation: 2, home: "b", kind: "move", at: "t", by: "p", on: "a" });
    expect(takeoverRecord(start, "c", "p", "t")).toEqual({ generation: 2, home: "c", kind: "takeover", at: "t", by: "p", on: "c" });
    expect(confirmRecord(start, "c", "p", "t")).toMatchObject({ generation: 2, kind: "confirm" });
  });

  it("are read only when whole", () => {
    expect(readHomeRecord({ generation: 1, home: "a", kind: "start", at: "t", by: "p", on: "a" })).toBeDefined();
    expect(readHomeRecord({ generation: 0, home: "a", kind: "start", at: "t", by: "p", on: "a" })).toBeUndefined();
    expect(readHomeRecord({ generation: 1, home: "a", kind: "elsewhere", at: "t", by: "p", on: "a" })).toBeUndefined();
    expect(readHomeMark({ ack: { generation: 2, home: "b" }, tookOver: 2 })).toEqual({ ack: { generation: 2, home: "b" }, tookOver: 2 });
    expect(readHomeMark({ ack: { generation: "2" }, tookOver: -1 })).toEqual({});
  });
});

describe("where a server stands", () => {
  const start = record(1, "a", "start", "2026-12-01T00:00:00.000Z");
  it("is the home, elsewhere, pending until acknowledged, or lost", () => {
    const marks = new Map<string, HomeMark>();
    expect(homeState({ record: start, self: "a", remaining: ["a", "b"], marks })).toEqual({ kind: "home" });
    expect(homeState({ record: start, self: "b", remaining: ["a", "b"], marks })).toEqual({ kind: "elsewhere", home: "a", removed: false });
    expect(homeState({ record: start, self: "b", remaining: ["b", "c"], marks })).toEqual({ kind: "elsewhere", home: "a", removed: true });
    const taken = takeoverRecord(start, "b", "p", "2026-12-01T00:00:01.000Z");
    expect(homeState({ record: taken, self: "b", remaining: ["b", "c"], marks })).toEqual({ kind: "pending", waitingFor: ["c"] });
    marks.set("c", { ack: { generation: 2, home: "b" } });
    expect(homeState({ record: taken, self: "b", remaining: ["b", "c"], marks })).toEqual({ kind: "pending", waitingFor: [] });
    marks.set("c", { ack: { generation: 2, home: "b" }, tookOver: 2 });
    expect(homeState({ record: taken, self: "c", remaining: ["b", "c"], marks })).toEqual({ kind: "lost", home: "b" });
    const confirmed = confirmRecord(taken, "b", "p", "2026-12-01T00:00:02.000Z");
    expect(homeState({ record: confirmed, self: "c", remaining: ["b", "c"], marks })).toEqual({ kind: "lost", home: "b" });
    expect(homeState({ record: confirmed, self: "b", remaining: ["b", "c"], marks })).toEqual({ kind: "home" });
  });

  it("acknowledges the merged record as it moves forward, never back", () => {
    const taken = takeoverRecord(start, "b", "p", "2026-12-01T00:00:01.000Z");
    expect(ackFor(taken, undefined)).toEqual({ generation: 2, home: "b" });
    expect(ackFor(taken, { generation: 2, home: "c" })).toEqual({ generation: 2, home: "b" });
    expect(ackFor(taken, { generation: 2, home: "b" })).toBeUndefined();
    expect(ackFor(taken, { generation: 3, home: "c" })).toBeUndefined();
  });
});

// A simulation: servers that know some records and some marks, takeovers by
// any of them once the home is removed, syncs between any two, and every
// server acting on what it knows after each step. At no point may two be
// the home.

interface Server {
  records: HomeRecord[];
  /** Each server's mark as this one knows it, with the version its writer gave it. */
  marks: Map<string, { mark: HomeMark; version: number }>;
}

type Step = { kind: "takeover"; who: number } | { kind: "sync"; from: number; to: number } | { kind: "override"; who: number };

const NAMES = ["b", "c", "d", "e"];

function merged(server: Server): HomeRecord {
  return mergeHomes(server.records);
}

function marksOf(server: Server): Map<string, HomeMark> {
  return new Map([...server.marks].map(([name, entry]) => [name, entry.mark]));
}

function writeMark(server: Server, self: string, mark: HomeMark): void {
  const version = (server.marks.get(self)?.version ?? 0) + 1;
  server.marks.set(self, { mark, version });
}

/** What a server does after anything changed: acknowledge, and confirm a takeover everyone acknowledged. */
function settle(servers: Server[], who: number, clock: { now: number }): void {
  const self = NAMES[who] as string;
  const server = servers[who] as Server;
  const record = merged(server);
  const own = server.marks.get(self)?.mark ?? {};
  const ack = ackFor(record, own.ack);
  if (ack !== undefined) writeMark(server, self, { ...own, ack });
  const state = homeState({ record, self, remaining: NAMES, marks: marksOf(server) });
  if (state.kind === "pending" && state.waitingFor.length === 0) {
    const confirmed = confirmRecord(record, self, "p", new Date(clock.now++).toISOString());
    server.records.push(confirmed);
    writeMark(server, self, { ...(server.marks.get(self)?.mark ?? {}), ack: { generation: confirmed.generation, home: self } });
  }
}

function homes(servers: Server[]): string[] {
  return servers.flatMap((server, i) => {
    const self = NAMES[i] as string;
    return homeState({ record: merged(server), self, remaining: NAMES, marks: marksOf(server) }).kind === "home" ? [self] : [];
  });
}

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant("takeover" as const), who: fc.integer({ min: 0, max: 3 }) }),
  fc.record({ kind: fc.constant("sync" as const), from: fc.integer({ min: 0, max: 3 }), to: fc.integer({ min: 0, max: 3 }) }),
);

describe("two servers are never the home at once", () => {
  it("whatever takeovers and syncs happen, in any order", async () => {
    await fc.assert(
      fc.property(fc.array(step, { minLength: 1, maxLength: 60 }), (steps) => {
        const start = record(1, "a", "start", "2026-12-01T00:00:00.000Z");
        const servers: Server[] = NAMES.map(() => ({ records: [start], marks: new Map() }));
        const clock = { now: Date.parse("2026-12-01T00:00:01.000Z") };
        for (const each of steps) {
          if (each.kind === "takeover") {
            const server = servers[each.who] as Server;
            const self = NAMES[each.who] as string;
            const current = merged(server);
            // Only when the home is a removed server ("a" is): never over a remaining one.
            if (!NAMES.includes(current.home)) {
              const taken = takeoverRecord(current, self, "p", new Date(clock.now++).toISOString());
              server.records.push(taken);
              writeMark(server, self, { ack: { generation: taken.generation, home: self }, tookOver: taken.generation });
            }
            settle(servers, each.who, clock);
          } else if (each.kind === "sync" && each.from !== each.to) {
            const from = servers[each.from] as Server;
            const to = servers[each.to] as Server;
            for (const known of from.records) if (!to.records.includes(known)) to.records.push(known);
            for (const [name, entry] of from.marks) {
              const theirs = to.marks.get(name);
              if (theirs === undefined || theirs.version < entry.version) to.marks.set(name, entry);
            }
            settle(servers, each.to, clock);
          }
          expect(homes(servers).length).toBeLessThanOrEqual(1);
        }
      }),
      { numRuns: 500 },
    );
  });

  it("and once every server has synced with every other, one of them is", async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 4 }), (takers) => {
        const start = record(1, "a", "start", "2026-12-01T00:00:00.000Z");
        const servers: Server[] = NAMES.map(() => ({ records: [start], marks: new Map() }));
        const clock = { now: Date.parse("2026-12-01T00:00:01.000Z") };
        for (const who of takers) {
          const server = servers[who] as Server;
          const self = NAMES[who] as string;
          if (merged(server).home === "a") {
            const taken = takeoverRecord(merged(server), self, "p", new Date(clock.now++).toISOString());
            server.records.push(taken);
            writeMark(server, self, { ack: { generation: taken.generation, home: self }, tookOver: taken.generation });
          }
        }
        for (let round = 0; round < 4; round++) {
          for (let from = 0; from < 4; from++) {
            for (let to = 0; to < 4; to++) {
              if (from === to) continue;
              const source = servers[from] as Server;
              const target = servers[to] as Server;
              for (const known of source.records) if (!target.records.includes(known)) target.records.push(known);
              for (const [name, entry] of source.marks) {
                const theirs = target.marks.get(name);
                if (theirs === undefined || theirs.version < entry.version) target.marks.set(name, entry);
              }
              settle(servers, to, clock);
            }
          }
        }
        expect(homes(servers)).toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });
});
