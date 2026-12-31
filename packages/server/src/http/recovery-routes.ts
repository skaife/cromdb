// The routes for a database's backups and the versions recovered from its
// old files: the backups the server keeps, recovering from one, and the
// suspects a recover found, to accept or discard. Like every database route,
// the driver calls are made as the person logged in, so the engine's rules
// apply: database admins recover, list, accept and discard, and accepting
// also needs the access a save, a create or a delete would.

import { join } from "node:path";
import { DriverError, type SuspectData } from "@cromdb/driver";
import { checkSet, RestoreError } from "../backups/restore.js";
import type { ManifestFile } from "../backups/sets.js";
import type { OpenDatabase } from "../databases.js";
import { SERVER_PRINCIPAL } from "../directory/directory.js";
import { stateOf } from "../states.js";
import { serverFile } from "../store/server-db.js";
import {
  call,
  database,
  databaseParam,
  documentJson,
  error,
  info,
  json,
  NO_DATABASE,
  notFound,
  onHandle,
  personId,
  run,
  visibleDatabase,
} from "./database-routes.js";
import { ApiError } from "./errors.js";
import { peerErrors } from "./peer-routes.js";
import type { Context, Route } from "./route.js";
import { AccessDifferences, Adopted, DatabaseBackups, PAGE_LIMIT, RecoverRequest, Recovered, SuspectAccept, SuspectAcceptContent, SuspectPage, Written } from "./schemas.js";

/** Suspects are counted up to this many for the Backups tab. */
export const SUSPECT_COUNT_CAP = 1000;

const keyParams = { ...databaseParam, key: "The suspect's key, as listed (URL-encoded)" };
const notAdmin = error("ACCESS_DENIED: you aren't an admin of this database.");

/** The database, if the person is one of its admins; else 403 (or 404 for someone who can't see it). */
async function adminDatabase(context: Context, what: string): Promise<OpenDatabase> {
  const { db, access } = await visibleDatabase(context);
  if (!access.admin) {
    throw new ApiError("ACCESS_DENIED", `Only the database's admins can ${what}`);
  }
  return db;
}

/** This database's file in each backup set, newest set first. */
function backupsInSets(context: Context, databaseId: string): { set: string; folder: string; file: ManifestFile; finishedAt: string }[] {
  const { backups } = context.services;
  const inSets = [];
  for (const summary of [...backups.list()].reverse()) {
    const found = backups.set(summary.name);
    const file = found?.manifest.files.find((entry) => entry.role === "database" && entry.databaseId === databaseId);
    if (found !== undefined && file !== undefined) {
      inSets.push({ set: summary.name, folder: found.folder, file, finishedAt: found.manifest.finishedAt });
    }
  }
  return inSets;
}

async function countSuspects(context: Context, db: OpenDatabase): Promise<{ suspects: number; suspectsCapped: boolean; sameClock: number }> {
  let count = 0;
  let sameClock = 0;
  let after: string | undefined;
  do {
    const page = await run(context, db, "suspects.list", { limit: PAGE_LIMIT.max, ...(after === undefined ? {} : { after }) });
    count += page.suspects.length;
    sameClock += page.suspects.filter((suspect) => suspect.sameClock === true).length;
    after = page.next ?? undefined;
  } while (after !== undefined && count <= SUSPECT_COUNT_CAP);
  return { suspects: Math.min(count, SUSPECT_COUNT_CAP), suspectsCapped: count > SUSPECT_COUNT_CAP, sameClock };
}

/** A suspect as the API shows it, with the document as this replica holds it now, when the person can read it. */
async function suspectJson(context: Context, db: OpenDatabase, suspect: SuspectData) {
  let currentDocument;
  try {
    const { document } = await call(context, db, "documents.get", { id: suspect.documentId });
    if (document !== null) currentDocument = documentJson(document, false);
  } catch (caught) {
    if (!(caught instanceof DriverError) || (caught.code !== "NOT_FOUND" && caught.code !== "ACCESS_DENIED")) throw caught;
  }
  return {
    key: suspect.key,
    documentId: suspect.documentId,
    reason: suspect.reason,
    from: suspect.from,
    ...fromName(context, db, suspect.from),
    recoveredAt: suspect.recoveredAt,
    document: documentJson(suspect.document, false),
    current: suspect.current,
    ...(currentDocument === undefined ? {} : { currentDocument }),
    sameClock: suspect.sameClock === true,
  };
}

/** The name of the server whose replica an instance is, if any has it now. */
function fromName(context: Context, db: OpenDatabase, instanceId: string): { fromName?: string } {
  const holder = context.services.peers.holderOf(db.record.databaseId, instanceId);
  return holder === undefined ? {} : { fromName: holder.name };
}

function key(context: Context): string {
  return context.params["key"] ?? "";
}

export const RECOVERY_ROUTES: readonly Route[] = [
  {
    method: "get",
    path: "/api/v0/databases/{databaseId}/backups",
    operationId: "getDatabaseBackups",
    summary:
      "The database's backups the server keeps, in the backup sets, and the files restores replaced (kept 30 days); and how many suspects are waiting. For the database's admins.",
    tag: "databases",
    auth: "person",
    pathParams: databaseParam,
    responses: { 200: json("The backups, and the files kept aside.", DatabaseBackups), 403: notAdmin, 404: notFound },
    handler: async (context) => {
      const db = await adminDatabase(context, "see its backups");
      const { instanceId } = await info(context, db);
      return {
        status: 200,
        json: {
          backups: backupsInSets(context, db.record.databaseId).map((backup) => ({
            set: backup.set,
            finishedAt: backup.finishedAt,
            bytes: backup.file.bytes,
            instanceId: backup.file.instanceId,
            ofThisReplica: backup.file.instanceId === instanceId,
          })),
          replaced: context.services.databases.replacedFiles(db.record.databaseId).reverse(),
          ...(await countSuspects(context, db)),
        },
      };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/recover",
    operationId: "recoverDatabase",
    summary:
      "Compares a backup of the database (in a backup set), or a file a restore replaced, with this replica, and keeps each version only that file has as a suspect, to accept or discard. Writes no document. Recovering again from the same file finds only what it hasn't compared before. For the database's admins.",
    tag: "databases",
    auth: "person",
    pathParams: databaseParam,
    body: RecoverRequest,
    responses: {
      200: json("Compared.", Recovered),
      403: notAdmin,
      404: error(`NOT_FOUND: ${NO_DATABASE} Or no such set holding the database, or no such replaced file.`),
      409: error(
        "RECOVER_REFUSED: it can't be compared: it is a backup of this replica itself, or it was changed or damaged since the backup. READ_ONLY: this replica takes no changes now.",
      ),
    },
    handler: async (context) => {
      const db = await adminDatabase(context, "recover from an old file");
      const { databaseId } = db.record;
      const body = context.body as { set?: string; replaced?: string };
      let source: string;
      let what: string;
      if (body.set !== undefined) {
        const backup = backupsInSets(context, databaseId).find((entry) => entry.set === body.set);
        if (backup === undefined) {
          throw new ApiError("NOT_FOUND", `There is no backup set ${JSON.stringify(body.set)} holding this database`);
        }
        try {
          await checkSet(backup.folder, (file) => file.path === backup.file.path);
        } catch (caught) {
          if (caught instanceof RestoreError) throw new ApiError("RECOVER_REFUSED", caught.message);
          throw caught;
        }
        source = join(backup.folder, ...backup.file.path.split("/"));
        what = `its backup in the set ${backup.set}`;
      } else {
        const name = body.replaced ?? "";
        const path = context.services.databases.replacedPath(databaseId, name);
        if (path === undefined) {
          throw new ApiError("NOT_FOUND", `This database has no replaced file ${JSON.stringify(name)}`);
        }
        source = path;
        what = `databases/replaced/${name}`;
      }
      let found;
      try {
        found = await context.services.databases.withCopy(source, (path) => run(context, db, "database.recover", { from: serverFile(path) }));
      } catch (caught) {
        if (caught instanceof DriverError && caught.code === "SYNC_MISMATCH") {
          throw new ApiError("RECOVER_REFUSED", `${caught.message}: ${what} has nothing this replica doesn't`);
        }
        throw caught;
      }
      context.services.log(
        `Database ${databaseId} (${JSON.stringify(db.record.name)}) recovered from ${what} by ${personId(context)}: ${found.suspects} suspects, ${found.known} known, ${found.seen} seen before`,
      );
      const old = context.services.databases.oldFile(databaseId);
      if (old?.replaced != null && old.replaced === body.replaced) await context.services.databases.oldFileDone(databaseId, personId(context), "recovered from it after a new replica");
      return { status: 200, json: { suspects: found.suspects, known: found.known, seen: found.seen } };
    },
  },
  {
    method: "get",
    path: "/api/v0/databases/{databaseId}/suspects",
    operationId: "listSuspects",
    summary: "The suspects waiting: versions only an old file had, found by recovering, ordered by key. They are kept on this replica only, and never replicated. For the database's admins.",
    tag: "databases",
    auth: "person",
    strictQuery: true,
    query: {
      limit: { type: "integer", minimum: 1, maximum: PAGE_LIMIT.max, default: PAGE_LIMIT.default },
      after: { type: "string", maxLength: 2000, description: "The next value of the page before" },
    },
    pathParams: databaseParam,
    responses: { 200: json("A page of suspects.", SuspectPage), 403: notAdmin, 404: notFound },
    handler: async (context) => {
      const db = await adminDatabase(context, "see its suspects");
      const limit = typeof context.query["limit"] === "number" ? context.query["limit"] : PAGE_LIMIT.default;
      const after = typeof context.query["after"] === "string" ? context.query["after"] : undefined;
      const page = await run(context, db, "suspects.list", { limit, ...(after === undefined ? {} : { after }) });
      const suspects = [];
      for (const suspect of page.suspects) suspects.push(await suspectJson(context, db, suspect));
      return { status: 200, json: { suspects, next: page.next } };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/suspects/{key}/accept",
    operationId: "acceptSuspect",
    summary:
      "Writes the suspect's version as a new version of its document, which replicates. For the database's admins, with the access a save needs (a create, for a document this replica doesn't have; a delete, for a deletion). ifVersion is the suspect's current, left out only when that is null.",
    tag: "databases",
    auth: "person",
    pathParams: keyParams,
    body: SuspectAccept,
    responses: {
      200: json("Accepted.", Written),
      403: error("ACCESS_DENIED: you aren't an admin of this database, or you can't write this document."),
      404: error(`NOT_FOUND: ${NO_DATABASE} Or no suspect waiting with this key.`),
      409: error("READ_ONLY: this replica takes no changes now."),
      412: error("STALE_VERSION: the document changed since the suspect was read; read it again."),
    },
    handler: async (context) => {
      const { db } = await visibleDatabase(context);
      const { ifVersion } = context.body as { ifVersion?: string };
      const written = await run(context, db, "suspects.accept", { key: key(context), ...(ifVersion === undefined ? {} : { ifVersion }) });
      return { status: 200, json: { editedThroughConflict: written.editedThroughConflict } };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/suspects/{key}/accept-content",
    operationId: "acceptSuspectWithContent",
    summary: "As accept, with content a person merged from the suspect and the document as it is now. Not for a deletion.",
    tag: "databases",
    auth: "person",
    pathParams: keyParams,
    body: SuspectAcceptContent,
    responses: {
      200: json("Accepted.", Written),
      400: error("INVALID_INPUT: the body isn't valid, or the suspect is a deletion."),
      403: error("ACCESS_DENIED: you aren't an admin of this database, or you can't write this document."),
      404: error(`NOT_FOUND: ${NO_DATABASE} Or no suspect waiting with this key.`),
      409: error("READ_ONLY: this replica takes no changes now."),
      412: error("STALE_VERSION: the document changed since the suspect was read; read it again."),
    },
    handler: async (context) => {
      const { db } = await visibleDatabase(context);
      const body = context.body as { ifVersion?: string; content: Record<string, unknown>; fieldTypes?: Record<string, "datetime">; readers?: string[]; writers?: string[] };
      const written = await run(context, db, "suspects.acceptWithContent", {
        key: key(context),
        content: body.content as never,
        ...(body.ifVersion === undefined ? {} : { ifVersion: body.ifVersion }),
        ...(body.fieldTypes === undefined ? {} : { fieldTypes: body.fieldTypes }),
        ...(body.readers === undefined ? {} : { readers: body.readers }),
        ...(body.writers === undefined ? {} : { writers: body.writers }),
      });
      return { status: 200, json: { editedThroughConflict: written.editedThroughConflict } };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/suspects/{key}/discard",
    operationId: "discardSuspect",
    summary: "Drops the suspect, and recovering again never offers it. Nothing is written, except for one a sync brought (sameClock): the document here is written once more, so that every server keeps it. For the database's admins.",
    tag: "databases",
    auth: "person",
    pathParams: keyParams,
    responses: {
      204: { description: "Discarded." },
      403: notAdmin,
      404: error(`NOT_FOUND: ${NO_DATABASE} Or no suspect waiting with this key.`),
      409: error("READ_ONLY: for one a sync brought (sameClock), this replica takes no changes now."),
      503: error("SYNC_PENDING: for one a sync brought (sameClock), changes to this database wait. DATABASE_RESTORING, JOINING: as for any route."),
    },
    worksReadOnly: true,
    handler: async (context) => {
      const db = await adminDatabase(context, "discard suspects");
      const { suspect } = await run(context, db, "suspects.get", { key: key(context) });
      // Settling one a sync brought is a change like any other.
      if (suspect?.sameClock === true) await peerErrors(() => (context.services.peers.requireWrites(db.record.databaseId), { status: 204 }));
      await run(context, db, "suspects.discard", { key: key(context) });
      return { status: 204 };
    },
  },
  {
    method: "get",
    path: "/api/v0/databases/{databaseId}/access-differences",
    operationId: "listAccessDifferences",
    summary:
      "Access lists other than the ones in force that this replica knows of: those an old file put back here had before it joined the others again, and those another server has that no sync can settle. For the database's admins.",
    tag: "databases",
    auth: "person",
    pathParams: databaseParam,
    responses: { 200: json("The lists, oldest first; none usually.", AccessDifferences), 403: notAdmin, 404: notFound },
    handler: async (context) => {
      const db = await adminDatabase(context, "see other access lists");
      const { differences } = await run(context, db, "acl.differences", {});
      return { status: 200, json: { differences: differences.map((one) => ({ ...one, ...fromName(context, db, one.from) })) } };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/access-differences/dismiss",
    operationId: "dismissAccessDifferences",
    summary: "Forgets the other access lists, on this server only. The lists in force stay as they are. For the database's admins.",
    tag: "databases",
    auth: "person",
    pathParams: databaseParam,
    responses: { 204: { description: "Forgotten." }, 403: notAdmin, 404: notFound },
    worksReadOnly: true,
    handler: async (context) => {
      const db = await adminDatabase(context, "dismiss other access lists");
      await run(context, db, "acl.dismissDifferences", {});
      return { status: 204 };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/old-file/done",
    operationId: "oldFileDone",
    summary:
      "Ends the notice that an old file of the database was put back, once there is nothing left to do about it. Recovering from the old file after a new replica ends it too. Nothing in the database changes. For server admins.",
    tag: "databases",
    auth: "serverAdmin",
    pathParams: databaseParam,
    responses: {
      204: { description: "The notice is gone." },
      404: error(`NOT_FOUND: ${NO_DATABASE} Or it has no such notice.`),
      409: error("NOT_ALLOWED: other servers hold the database and don't take changes from this replica: bring it up to date on its page first."),
    },
    worksReadOnly: true,
    handler: async (context) => {
      const { databases, peers } = context.services;
      const { databaseId } = database(context).record;
      const old = databases.oldFile(databaseId);
      if (old === undefined) throw new ApiError("NOT_FOUND", "There is no old file to deal with for this database");
      const holders = peers.otherHolders(databaseId);
      if (old.newReplicaAt === null && holders.length > 0) {
        throw new ApiError("NOT_ALLOWED", `${holders.map((server) => server.name).join(" and ")} ${holders.length === 1 ? "doesn't" : "don't"} take changes from this replica: bring it up to date on its page first`, { holders });
      }
      await databases.oldFileDone(databaseId, personId(context), "marked as done");
      return { status: 204 };
    },
  },
  {
    method: "post",
    path: "/api/v0/databases/{databaseId}/adopt",
    operationId: "adoptDatabase",
    summary:
      "Makes a database whose file is a backup (one put in place by hand) the live replica: it gets a new instance ID, the one it was a backup of is retired in it, and it takes writes again. Only safe when no other replica of the database is in use. For server admins.",
    tag: "databases",
    auth: "serverAdmin",
    pathParams: databaseParam,
    responses: {
      200: json("Adopted.", Adopted),
      404: notFound,
      409: error("ADOPT_REFUSED: the database's file isn't a backup, or other servers hold the database (details.holders: get a new replica from one instead, then recover from this file)."),
    },
    handler: async (context) => {
      const db = database(context);
      const holders = context.services.peers.otherHolders(db.record.databaseId);
      if (holders.length > 0) {
        throw new ApiError("ADOPT_REFUSED", `Other servers hold this database (${holders.map((server) => server.name).join(", ")}): get a new replica from one of them instead, then recover from this file`, { holders });
      }
      const sync = await onHandle(context, db, () => context.services.databases.driver.call("sync.state", { handle: db.handle, principal: SERVER_PRINCIPAL }));
      if (stateOf(sync) !== "backup") {
        throw new ApiError("ADOPT_REFUSED", "This database's file isn't a backup; only a backup is made the live replica");
      }
      const done = await context.services.databases.adoptInPlace(db.record.databaseId, personId(context));
      return { status: 200, json: { instanceId: done.instanceId, retired: done.retired } };
    },
  },
];
