// Versions a person must decide about: which are suspects, and the Suspect
// object a person decides with. They come from Database.recover (versions only
// an old file of a replica had) and from sync (a version with the clock of one
// here but other content). Database does the storage and access parts.
//
// Two versions with one clock come from a replica that went back and was written
// to: it used a count again. Every other rule takes equal clocks for the same
// version, so each replica keeps the one it has, and the other as a suspect.
// Settling them must reach the other replicas, whose clocks can't tell which
// of the two a later version was made from. So a version made while a clash is
// known says which versions its writer had seen, with a settle key for each:
// "<instanceId>/<n>", where n is settleNumber(version). It is a writer key
// like any other to engines that don't know this.

import { createHash } from "node:crypto";
import type { Document, WriteResult } from "./document.js";
import type { DocumentEnvelope } from "./envelope.js";
import type { StoredSuspect } from "./storage/adapter.js";
import { canonicalString, compare, countFor, type VectorClock } from "./vector-clock.js";

/**
 * Why a version is a suspect:
 *   "absent"      the document isn't on this replica at all: it never got
 *                 here, or it was deleted and purged, so accepting it may
 *                 bring back a document others deleted
 *   "concurrent"  the document is here, and this version isn't superseded by
 *                 anything here. That includes one with the clock of a
 *                 version here but other content, which a replica that went back
 *                 and was then written to can hold
 *   "deleted"     the old file deleted the document, which is live here
 */
export type SuspectReason = "absent" | "concurrent" | "deleted";

/**
 * @internal The key a version gets: its document's ID and its clock. Copies
 * that went back can hold different versions with one clock; the second one
 * recovered gets nth 2, and so on.
 */
export function suspectKey(primaryId: string, envelope: DocumentEnvelope, nth = 1): string {
  const key = `${primaryId}|${canonicalString(envelope.vectorClock)}`;
  return nth === 1 ? key : `${key}|${nth}`;
}

/** JSON with every object's keys sorted. Unlike canonicalize, never throws: a string with a lone surrogate is text like any other here. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, member: unknown) =>
    typeof member === "object" && member !== null && !Array.isArray(member)
      ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : member,
  );
}

/**
 * @internal Whether two versions say the same: both deletions, or the same
 * content, field types, readers and writers. Who wrote them and when doesn't
 * count: nothing would be lost by keeping only one.
 */
export function sameVersion(a: DocumentEnvelope, b: DocumentEnvelope): boolean {
  const said = (row: DocumentEnvelope) => (row.deleted ? "deleted" : sortedJson([row.content, row.fieldTypes, [...row.readers].sort(), [...row.writers].sort()]));
  return said(a) === said(b);
}

/** @internal The n of the settle key that says a writer had seen this version of a document. */
export function settleNumber(primaryId: string, version: DocumentEnvelope): number {
  const said = version.deleted ? "deleted" : sortedJson([version.content, version.fieldTypes, [...version.readers].sort(), [...version.writers].sort()]);
  const hash = createHash("sha256").update(`settle:${primaryId}|${canonicalString(version.vectorClock)}|${said}`, "utf8").digest("hex");
  return parseInt(hash.slice(0, 12), 16) + 1;
}

/** @internal Whether a clock holds this settle number, by any replica. */
export function settles(clock: VectorClock, number: number): boolean {
  return Object.keys(clock).some((key) => key.endsWith(`/${number}`) && countFor(clock, key) > 0);
}

/** @internal clock with instanceId's settle keys for these versions. */
export function withSettled(clock: VectorClock, instanceId: string, primaryId: string, versions: readonly DocumentEnvelope[]): VectorClock {
  const numbers = versions.map((version) => settleNumber(primaryId, version)).filter((number) => !settles(clock, number));
  return numbers.length === 0 ? clock : { ...clock, ...Object.fromEntries(numbers.map((number) => [`${instanceId}/${number}`, 1])) };
}

/**
 * @internal For each version of one document on the old file (its primary
 * row and conflict rows), whether this replica already has it or something
 * after it, and otherwise why it is a suspect.
 *
 * An equal clock alone doesn't make it known: a replica that went back writes
 * under clocks others hold for the versions it lost. clash says that is why
 * the version is a suspect. A version whose clock is before one here is
 * known, even if it came from such a replica: what this replica had under that
 * clock is gone, so there is nothing to compare it with.
 */
export function classify(
  old: readonly DocumentEnvelope[],
  here: readonly DocumentEnvelope[],
): { version: DocumentEnvelope; reason: SuspectReason | "known"; clash: boolean }[] {
  return old.map((version) => {
    let clash = false;
    for (const row of here) {
      const order = compare(version.vectorClock, row.vectorClock);
      if (order === "before" || (order === "equal" && sameVersion(version, row))) {
        return { version, reason: "known", clash: false };
      }
      clash ||= order === "equal";
    }
    return { version, reason: here.length === 0 ? "absent" : version.deleted ? "deleted" : "concurrent", clash };
  });
}

/** What Database.recover found. */
export interface RecoverResult {
  /** New suspects: versions only the old file had, not found by an earlier recover. */
  readonly suspects: number;
  /** Versions this replica already had, or had something after. */
  readonly known: number;
  /** Versions an earlier recover already compared, which were left as they were. */
  readonly seen: number;
}

/** @internal What a Suspect calls back into its Database for. */
export interface SuspectHost {
  accept(key: string, options: { ifVersion?: string; content?: Record<string, unknown>; readers?: unknown; writers?: unknown }): WriteResult;
  discard(key: string): void;
}

/**
 * A version kept aside on this replica, never replicated, until a person
 * accepts or discards it: one only an old file had, found by
 * Database.recover, or one a sync brought that has the clock of a version
 * here but other content (sameClock). A snapshot: read it again with
 * Database.suspects to see later changes.
 */
export class Suspect<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly #host: SuspectHost;
  /** Identifies the suspect on this replica: its document's ID and its version's clock, and a number if another version recovered had the same. */
  readonly key: string;
  readonly documentId: string;
  readonly reason: SuspectReason;
  /** The instance ID of the replica it was recovered from, or of the replica whose sync brought it. */
  readonly from: string;
  /**
   * A sync brought it: it has the same clock as a version here but other
   * content, so nothing could tell the two apart. A replica that went back was
   * written to. The other replicas can hold either as the current one, and
   * accepting or discarding settles it on all of them.
   */
  readonly sameClock: boolean;
  readonly recoveredAt: Date;
  /** The old file's version, read-only. For a deletion, deleted is true and its content is empty. */
  readonly document: Document<T>;
  /**
   * Everything this replica holds of the document now, as one version string,
   * or undefined if it holds nothing. Accepting needs it as ifVersion, so a
   * document that changed after this was read isn't overwritten.
   */
  readonly current: string | undefined;

  /** @internal Use Database.suspects. */
  constructor(host: SuspectHost, stored: StoredSuspect, document: Document<T>, current: string | undefined) {
    this.#host = host;
    this.key = stored.key;
    this.documentId = stored.primaryId;
    this.reason = stored.reason as SuspectReason;
    this.from = stored.from;
    this.sameClock = stored.clash === true;
    this.recoveredAt = new Date(stored.recoveredAt);
    this.document = document;
    this.current = current;
  }

  /**
   * Writes this version as a new version of the document here, as this
   * session's principal, with the access a save (or a create, for an absent
   * document, or a delete, for a deletion) would need. The new version comes
   * after every version here and the suspect's, so on every replica it
   * supersedes them; it replicates like any other write. A document absent
   * here keeps its ID. Accepting a deletion of a document absent here
   * writes nothing.
   *
   * ifVersion must be current (STALE_DOCUMENT if the document changed since);
   * leave it out only when current is undefined. The document's other pending
   * suspects are decided with this one. READ_ONLY on a replica that takes no
   * writes.
   */
  async accept(options: { ifVersion?: string } = {}): Promise<WriteResult> {
    return this.#host.accept(this.key, { ...(options.ifVersion === undefined ? {} : { ifVersion: options.ifVersion }) });
  }

  /** As accept, with content (and readers or writers, if given) a person merged, instead of the suspect's. Not for a deletion. */
  async acceptWithContent(options: { content: T; readers?: readonly string[]; writers?: readonly string[]; ifVersion?: string }): Promise<WriteResult> {
    return this.#host.accept(this.key, options);
  }

  /**
   * Drops the suspect, and recovering again never offers it. Nothing is
   * written, except for one with sameClock while the document is here: other
   * replicas may hold it as the current version, so what this replica has is
   * written as a new version, which takes the access a save needs and
   * settles it everywhere (READ_ONLY on a replica that takes no writes).
   */
  async discard(): Promise<void> {
    this.#host.discard(this.key);
  }
}
