// An old file of a database that someone put back, found at a start by its
// bookmark (bookmarks.ts): what is kept about it, until it is dealt with.
// Kept in the server database, one per database, so a restart doesn't lose it.

import type { JsonObject } from "@cromdb/driver";
import type { ServerDb } from "./store/server-db.js";
import { isIsoTime } from "./text.js";

export interface OldFile {
  readonly databaseId: string;
  /** The identity the file had. */
  readonly was: string;
  /** The identity it goes on with; null until it has it (a stop in between: the next start gives it one). */
  readonly instanceId: string | null;
  readonly noticedAt: string;
  /** What showed it: the bookmark beside the data, or only the one in the backups folder, so the whole data directory likely went back. */
  readonly found: "data" | "backups";
  /** The file's last change when it was found, and the last this server knew of. */
  readonly fileChangeAt: string | null;
  readonly lastKnownAt: string;
  /** Since a new replica took its place: when, and the name the old file is kept under in databases/replaced. newCopyAt is only its stored name: the API calls it newReplicaAt. */
  readonly newCopyAt: string | null;
  readonly replaced: string | null;
  /** Since the file joined the other servers' replicas, with a ticket from one that couldn't tell whether it was too old: until the first sync shows it isn't. */
  readonly joinedAt: string | null;
}

const text = (value: unknown): value is string => typeof value === "string";
const orNull = (value: unknown, is: (value: unknown) => boolean) => value === null || is(value);

function read(content: JsonObject): OldFile | undefined {
  const field = (key: string): unknown => (Object.hasOwn(content, key) ? content[key] : undefined);
  const [databaseId, was, instanceId, noticedAt, found, fileChangeAt, lastKnownAt, newCopyAt, replaced, joinedAt] = [
    field("databaseId"),
    field("was"),
    field("instanceId"),
    field("noticedAt"),
    field("found"),
    field("fileChangeAt"),
    field("lastKnownAt"),
    field("newCopyAt"),
    field("replaced"),
    field("joinedAt") ?? null,
  ];
  return text(databaseId) &&
    text(was) &&
    orNull(instanceId, text) &&
    isIsoTime(noticedAt) &&
    (found === "data" || found === "backups") &&
    orNull(fileChangeAt, isIsoTime) &&
    isIsoTime(lastKnownAt) &&
    orNull(newCopyAt, isIsoTime) &&
    orNull(replaced, text) &&
    orNull(joinedAt, isIsoTime)
    ? ({ databaseId, was, instanceId, noticedAt, found, fileChangeAt, lastKnownAt, newCopyAt, replaced, joinedAt } as OldFile)
    : undefined;
}

export function oldFile(serverDb: ServerDb, databaseId: string): OldFile | undefined {
  const content = serverDb.record("oldFile", databaseId);
  return content === undefined ? undefined : read(content);
}

export function oldFiles(serverDb: ServerDb): OldFile[] {
  return serverDb.records("oldFile").flatMap((content) => read(content) ?? []);
}

export function keepOldFile(serverDb: ServerDb, notice: OldFile): Promise<void> {
  return serverDb.putRecord("oldFile", { ...notice });
}
