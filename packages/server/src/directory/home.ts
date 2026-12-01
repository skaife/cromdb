// Homes: which server alone may make the edits that must never be made in
// two places at once. The directory has one (it resolves the directory's
// conflicts and merges duplicate invitations); each database will have its
// own (its access lists and name). Pure.
//
// A home is recorded as a HomeRecord, replicated with what it is the home
// of. It changes only in these ways, each writing the next generation:
//
//   start     the first home: the server that made it.
//   move      the home hands it to another server, which is the home as
//             soon as the record reaches it. Only the home can write it,
//             and it stops editing at once.
//   takeover  another server takes it, allowed only once the home's server
//             was removed. The taker is pending: it edits nothing until
//             every other remaining server has acknowledged it.
//   confirm   a pending taker every other server acknowledged writes this,
//             a generation later, and is then the home.
//
// Every server acknowledges the home it sees, in its own server record: the
// merged record's generation and home, written again whenever the merged
// record changes. The merged record only ever moves forward (more records
// known can only make it win more), so a server's ack does too.
//
// Why two servers can never both be the home: a taker confirms only once
// every other server's ack names it; two takers X and W confirming would
// need W's ack to name X (X's record beats W's) and X's to name W (W's
// beats X's), which the merge rule's total order rules out. A move's new
// home edits at once, but stops as soon as a record that beats the move
// reaches it, and only then acknowledges that record, so a taker it lost to
// can't confirm while it still edits.
//
// Two records written at once (two takeovers, say) merge by one rule every
// server applies: the higher generation; then the earlier time; then the
// lower serverId of the server that wrote it.

import { compareStrings, compareTimes } from "../text.js";

export const HOME_KINDS = ["start", "move", "takeover", "confirm"] as const;
export type HomeKind = (typeof HOME_KINDS)[number];

export interface HomeRecord {
  /** Goes up by one with every change of home. */
  readonly generation: number;
  /** The home's serverId. */
  readonly home: string;
  readonly kind: HomeKind;
  /** When it was written. */
  readonly at: string;
  /** Who: a person ID, or "setup" or "console". */
  readonly by: string;
  /** The serverId of the server that wrote it. */
  readonly on: string;
}

/** What a server acknowledged of a home: the first home it saw at a generation. */
export interface HomeAck {
  readonly generation: number;
  readonly home: string;
}

/** What a server's own record says of one home. */
export interface HomeMark {
  readonly ack?: HomeAck | undefined;
  /** The generation of this server's last takeover, if it took the home over. */
  readonly tookOver?: number | undefined;
}

/** Of two home records, the one that wins. Commutative, associative, idempotent. */
export function mergeHomeTwo(a: HomeRecord, b: HomeRecord): HomeRecord {
  if (a.generation !== b.generation) return a.generation > b.generation ? a : b;
  const byTime = compareTimes(a.at, b.at);
  if (byTime !== 0) return byTime < 0 ? a : b;
  const byServer = compareStrings(a.on, b.on);
  if (byServer !== 0) return byServer < 0 ? a : b;
  // The same generation, time and writer: the same record, or a fault; any
  // stable choice will do.
  return compareStrings(JSON.stringify(a), JSON.stringify(b)) <= 0 ? a : b;
}

export function mergeHomes(records: readonly HomeRecord[]): HomeRecord {
  const [first, ...rest] = records;
  if (first === undefined) throw new Error("No home records to merge");
  return rest.reduce(mergeHomeTwo, first);
}

/** Of two marks of one server (versions of its record in conflict), merged. */
export function mergeMarks(a: HomeMark, b: HomeMark): HomeMark {
  const ack = a.ack === undefined ? b.ack : b.ack === undefined ? a.ack : a.ack.generation !== b.ack.generation ? (a.ack.generation > b.ack.generation ? a.ack : b.ack) : compareStrings(a.ack.home, b.ack.home) <= 0 ? a.ack : b.ack;
  const tookOver = a.tookOver === undefined ? b.tookOver : b.tookOver === undefined ? a.tookOver : Math.max(a.tookOver, b.tookOver);
  return { ...(ack === undefined ? {} : { ack }), ...(tookOver === undefined ? {} : { tookOver }) };
}

/** Where a server stands with a home. */
export type HomeState =
  /** This server is the home and may edit. */
  | { readonly kind: "home" }
  /** This server took the home over and waits for these servers to acknowledge it; ready when none are left. */
  | { readonly kind: "pending"; readonly waitingFor: readonly string[] }
  /** Another server is the home. removed: its server was removed, so it may be taken over. */
  | { readonly kind: "elsewhere"; readonly home: string; readonly removed: boolean }
  /** This server took the home over, but another server's claim won. */
  | { readonly kind: "lost"; readonly home: string };

export interface HomeFacts {
  /** The merged record. */
  readonly record: HomeRecord;
  /** This server. */
  readonly self: string;
  /** Every server that isn't removed, this one included. */
  readonly remaining: readonly string[];
  /** Each server's mark of this home, by serverId, this one's included, with its ack already brought up to date (ackFor). */
  readonly marks: ReadonlyMap<string, HomeMark>;
}

/** Where self stands with the home. */
export function homeState(facts: HomeFacts): HomeState {
  const { record, self } = facts;
  const own = facts.marks.get(self) ?? {};
  if (record.home !== self) {
    // A takeover of self's that the merged record replaced at its own
    // generation, or confirmed for another a generation later, lost.
    const took = own.tookOver;
    if (took !== undefined && (took === record.generation || (took === record.generation - 1 && record.kind === "confirm"))) {
      return { kind: "lost", home: record.home };
    }
    return { kind: "elsewhere", home: record.home, removed: !facts.remaining.includes(record.home) };
  }
  if (record.kind !== "takeover") {
    return { kind: "home" };
  }
  const waitingFor = facts.remaining.filter((server) => {
    if (server === self) return false;
    const ack = facts.marks.get(server)?.ack;
    return ack === undefined || ack.generation !== record.generation || ack.home !== self;
  });
  return { kind: "pending", waitingFor };
}

/**
 * The ack self should write now for the merged record, or undefined if its
 * own already names it. An ack of a later generation stays: the record that
 * made it reaches this replica in time.
 */
export function ackFor(record: HomeRecord, current: HomeAck | undefined): HomeAck | undefined {
  if (current !== undefined && (current.generation > record.generation || (current.generation === record.generation && current.home === record.home))) return undefined;
  return { generation: record.generation, home: record.home };
}

/** The record a move writes: by the home, to another server. */
export function moveRecord(current: HomeRecord, to: string, by: string, on: string, at: string): HomeRecord {
  return { generation: current.generation + 1, home: to, kind: "move", at, by, on };
}

/** The record a takeover writes: by a remaining server, after the home's server was removed. */
export function takeoverRecord(current: HomeRecord, self: string, by: string, at: string): HomeRecord {
  return { generation: current.generation + 1, home: self, kind: "takeover", at, by, on: self };
}

/** The record a pending taker writes once every other server acknowledged it, or a server admin's override of the wait. */
export function confirmRecord(current: HomeRecord, self: string, by: string, at: string): HomeRecord {
  return { generation: current.generation + 1, home: self, kind: "confirm", at, by, on: self };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/** A home record from stored JSON, or undefined if it isn't one. */
export function readHomeRecord(value: unknown): HomeRecord | undefined {
  if (!isObject(value)) return undefined;
  const { generation, home, kind, at, by, on } = value;
  if (
    !isGeneration(generation) ||
    typeof home !== "string" ||
    typeof kind !== "string" ||
    !(HOME_KINDS as readonly string[]).includes(kind) ||
    typeof at !== "string" ||
    typeof by !== "string" ||
    typeof on !== "string"
  ) {
    return undefined;
  }
  return { generation, home, kind: kind as HomeKind, at, by, on };
}

/** A mark from stored JSON; anything unreadable in it is left out. */
export function readHomeMark(value: unknown): HomeMark {
  if (!isObject(value)) return {};
  const ack = isObject(value["ack"]) && isGeneration(value["ack"]["generation"]) && typeof value["ack"]["home"] === "string" ? { generation: value["ack"]["generation"], home: value["ack"]["home"] } : undefined;
  const tookOver = isGeneration(value["tookOver"]) ? value["tookOver"] : undefined;
  return { ...(ack === undefined ? {} : { ack }), ...(tookOver === undefined ? {} : { tookOver }) };
}
