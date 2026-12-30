import { isUuid } from "./replication.js";

// Whether a replica's storage went back: someone put an old file of it in
// place. Nothing in the file itself can show that, so the app keeps a
// bookmark outside the file, and the next opening compares the two before it
// writes anything.

/**
 * Where a replica's change log was, from Database.bookmark: plain JSON, to
 * keep outside the storage it describes, somewhere that isn't put back
 * together with it. Give the latest one to Session.openDatabase.
 */
export interface Bookmark {
  readonly instanceId: string;
  /** The change log's end. */
  readonly seq: number;
  /** Identifies the change entry there; null if a purge had removed it, or the log is empty. */
  readonly entry: string | null;
}

/** @internal How a storage differs from its bookmark. */
export interface Mismatch {
  readonly why: string;
  /** Its log went another way: it was written to after it went back. */
  readonly forked: boolean;
}

/** What a storage says of its own log, to compare with a bookmark. */
export interface LogState {
  readonly instanceId: string;
  readonly lastSeq: number;
  /** The identity of the entry at seq, or undefined if it isn't there. */
  entryAt(seq: number): string | undefined;
}

/** @internal Checks a bookmark's shape and returns a copy. TypeError if it isn't one. */
export function parseBookmark(value: unknown): Bookmark {
  const fields = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const own = (key: string): unknown => (Object.hasOwn(fields, key) ? fields[key] : undefined);
  const [instanceId, seq, entry] = [own("instanceId"), own("seq"), own("entry")];
  if (
    !isUuid(instanceId) ||
    !Number.isSafeInteger(seq) ||
    (seq as number) < 0 ||
    !(entry === null || (typeof entry === "string" && entry.length > 0))
  ) {
    throw new TypeError("bookmark must be what Database.bookmark returned: { instanceId, seq, entry }");
  }
  return { instanceId, seq: seq as number, entry };
}

/**
 * @internal Why the storage isn't the one the bookmark was made from, or a
 * later state of it; undefined if it is. A crash can only leave the bookmark
 * behind the storage, since it is made from what is already committed, so a
 * good storage always passes. A purge can remove the entry the bookmark
 * names; the position alone counts then.
 */
export function wentBack(bookmark: Bookmark, log: LogState): Mismatch | undefined {
  if (log.instanceId !== bookmark.instanceId) {
    return { why: `it holds replica ${JSON.stringify(log.instanceId)}, but the bookmark is of replica ${JSON.stringify(bookmark.instanceId)}`, forked: false };
  }
  if (log.lastSeq < bookmark.seq) {
    return { why: `its change log ends at ${log.lastSeq}, but the bookmark was made at ${bookmark.seq}`, forked: false };
  }
  const entry = bookmark.entry === null ? undefined : log.entryAt(bookmark.seq);
  if (entry !== undefined && entry !== bookmark.entry) {
    return { why: `its change log has another entry at ${bookmark.seq} than when the bookmark was made`, forked: true };
  }
  return undefined;
}
