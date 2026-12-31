// JSON Schema (2020-12) for the API's request and response bodies. The same
// objects check requests at run time, check responses in tests, and go into
// openapi.json under components.schemas by the names in NAMED_SCHEMAS.
//
// Every object is closed (additionalProperties: false), so a field that isn't
// documented can't reach a client unnoticed.

import { SCHEMAS } from "@cromdb/driver";
import { STATUSES } from "../directory/person.js";

export type Schema = Readonly<Record<string, unknown>>;

/** Pages of a list: how many by default, and at most. */
export const PAGE_LIMIT = { default: 50, max: 1000 };

function object(properties: Record<string, Schema>, required: readonly string[] = Object.keys(properties)): Schema {
  return { type: "object", properties, required, additionalProperties: false };
}

const string: Schema = { type: "string" };
const boolean: Schema = { type: "boolean" };
/** An ISO 8601 date and time in UTC, as Date.prototype.toISOString writes it. */
const timestamp: Schema = { type: "string", format: "date-time" };
const nullableString: Schema = { type: ["string", "null"] };

/** Every error response: a code to act on and a message for people. */
export const ErrorBody: Schema = object({
  error: object(
    {
      code: string,
      message: string,
      details: { type: "object" },
    },
    ["code", "message"],
  ),
});

export const Health: Schema = object({ status: { const: "ok" } });

/** The description of this API, as served. */
export const OpenApiDocument: Schema = { type: "object" };

/** The person logged in. */
export const Me: Schema = object({
  personId: string,
  displayName: nullableString,
  email: string,
  serverAdmin: boolean,
  /** The server's name, for the page header. */
  serverName: string,
});

/** What anyone may know of the server before logging in. */
export const About: Schema = object({ serverName: string });

/** What everyone may see of a person whose ID they hold. */
export const PersonCard: Schema = object({
  personId: string,
  displayName: nullableString,
});

/** At most this many people's cards in one request. */
export const CARDS_LIMIT = 100;

export const PersonCards: Schema = object({ people: { type: "array", items: PersonCard } });

export const Login: Schema = object({ issuer: string, subject: string, addedAt: timestamp });

/** A person in full, for server admins. */
export const Person: Schema = object({
  personId: string,
  email: string,
  displayName: nullableString,
  status: { enum: [...STATUSES] },
  statusAt: timestamp,
  /** A person ID, or "setup" or "console". */
  statusBy: string,
  serverAdmin: boolean,
  invitedBy: string,
  invitedAt: timestamp,
  logins: { type: "array", items: Login },
});

export const PeoplePage: Schema = object({
  people: { type: "array", items: Person },
  /** Pass as "after" for the next page; null on the last page. */
  next: nullableString,
});

export const ServerAdminChange: Schema = object({ serverAdmin: boolean });

export const NewInvitation: Schema = object({ email: { type: "string", minLength: 1, maxLength: 320 }, serverAdmin: boolean }, ["email"]);

// ---------------------------------------------------------------------------
// Databases and documents

/** A property's schema in a driver operation's input, so the API takes exactly what the driver does. */
function driverInput(operation: keyof typeof SCHEMAS, name: string): Schema {
  const properties = (SCHEMAS[operation].input as { properties?: Readonly<Record<string, Schema>> }).properties;
  const schema = properties !== undefined && Object.hasOwn(properties, name) ? properties[name] : undefined;
  if (schema === undefined) {
    throw new Error(`The driver's ${operation} takes no ${name}`);
  }
  return schema;
}

/** User data: any JSON object. */
export const Content: Schema = driverInput("documents.create", "content");
/** JSON Pointers into content of the fields that hold a datetime, as ISO strings. */
export const FieldTypes: Schema = driverInput("documents.create", "fieldTypes");
/** Which documents find returns. */
export const FindFilter: Schema = driverInput("documents.find", "filter");

const names: Schema = { type: "array", items: string };

/** What the person logged in may do in a database. */
export const Access: Schema = object({
  /** In any of the database's lists, and not in noAccess: they know it exists. */
  visible: boolean,
  read: boolean,
  write: boolean,
  create: boolean,
  admin: boolean,
});

/**
 * A database's home: the one server that may change its access lists and
 * name. state is this server's: "home"; "pending" (it took the home over and
 * waits for the other servers that hold it, waitingFor); "elsewhere"; or
 * "lost" (its takeover lost to another server's). removed: the home's server
 * was removed, so the access lists and name are frozen until another holder
 * becomes the home.
 */
export const DatabaseHome: Schema = object({
  serverId: string,
  name: string,
  publicUrl: nullableString,
  here: boolean,
  state: { enum: ["home", "pending", "elsewhere", "lost"] },
  kind: { enum: ["start", "move", "takeover", "confirm"] },
  generation: { type: "integer" },
  removed: boolean,
  waitingFor: { type: "array", items: string },
});

/**
 * An old file of the database that someone put back, found by the server at
 * a start. It goes on with that file: nothing is refused, but the other
 * servers that hold the database don't take its changes until it is
 * brought up to date.
 */
export const OldFile: Schema = object({
  noticedAt: timestamp,
  /** "data": this database's file alone; "backups": found only by what is kept in the backups folder, so the whole data directory was likely put back. */
  found: { enum: ["data", "backups"] },
  /** The file's last change when it was found; null if it had none. */
  fileChangeAt: { type: ["string", "null"], format: "date-time" },
  /** The server knew of changes up to then. What it had between the two isn't in the file. */
  lastKnownAt: timestamp,
  /** When a new replica took its place; null while it is in use. */
  newReplicaAt: { type: ["string", "null"], format: "date-time" },
  /** The name the old file is kept under since then, to recover from. */
  replaced: nullableString,
});

export const Database: Schema = object({
  databaseId: string,
  name: string,
  createdAt: timestamp,
  /** A person ID. */
  createdBy: string,
  access: Access,
  /**
   * This server's replica: "ok"; "stale" (takes no writes until it is resynced);
   * "backup" (a backup put in place, which takes no writes and doesn't sync);
   * "rewound" (a sync found it went back) or "retired" (its own replica is
   * retired): read-only for good.
   */
  state: { enum: ["ok", "stale", "backup", "rewound", "retired"] },
  /** Its home; null before it is in the deployment's catalog. */
  home: { oneOf: [{ type: "null" }, DatabaseHome] },
  /** The server can't tell whether its replica is the latest, so changes wait until it has synced it with another server that holds it (503 SYNC_PENDING). */
  syncPending: boolean,
  /** The other servers of the deployment that hold it: a bad replica here gets a new replica from one of them. */
  otherHolders: { type: "array", items: object({ serverId: string, name: string }) },
  /** A new replica this server asked for and waits for, from a server that runs the link to it; null when none. */
  newReplica: { oneOf: [{ type: "null" }, object({ from: string, fromName: string, requestedAt: timestamp })] },
  /** An old file of it that was put back, until that is dealt with; for its admins and server admins, else null. */
  oldFile: { oneOf: [{ type: "null" }, OldFile] },
});

/** A registered database the server couldn't open. Only server admins see these. */
export const UnavailableDatabase: Schema = object({ databaseId: string, name: string, reason: string });

export const DatabaseList: Schema = object({
  databases: { type: "array", items: Database },
  /** Always empty for anyone but server admins. */
  unavailable: { type: "array", items: UnavailableDatabase },
});

export const NewDatabase: Schema = object({ name: { type: "string", minLength: 1, maxLength: 200 } });

/** For the databases list: how many replicas, and how many documents in conflict that you can read. */
export const DatabaseSummary: Schema = object({
  replicas: { type: "integer", minimum: 0 },
  conflicts: { type: "integer", minimum: 0 },
  /** Counting stopped at the cap: there may be more. */
  conflictsCapped: boolean,
});

/** How many days a deletion is kept before a purge may remove it, as the engine allows. */
const purgeAfterDays: Schema = { type: "integer", minimum: 1, maximum: 3650 };

export const DatabaseSettings: Schema = object({
  databaseId: string,
  /** The name on this server. */
  name: string,
  /** Shared by every replica; when two admins change it before their replicas sync, the larger value wins. */
  purgeAfterDays,
  level: { type: "integer" },
  /** The file's size and the free space inside it, which compacting gives back. */
  space: { type: "object", properties: { totalBytes: { type: "integer" }, freeBytes: { type: "integer" } }, required: ["totalBytes", "freeBytes"], additionalProperties: false },
  /** When maintenance last compacted it, if it has. */
  compactedAt: { type: "string", format: "date-time" },
}, ["databaseId", "name", "purgeAfterDays", "level"]);

export const DatabaseSettingsChange: Schema = object({ name: { type: "string", minLength: 1, maxLength: 200 }, purgeAfterDays });

export const Replica: Schema = object(
  {
    instanceId: string,
    name: string,
    createdAt: timestamp,
    /** The replica this server holds. */
    thisReplica: boolean,
    /** For the other replicas: how far into that replica's log this replica is known to hold everything. 0 if nothing yet. */
    knownThrough: { type: "integer", minimum: 0 },
    /** A retired replica's changes are refused from then on. */
    status: { enum: ["active", "retired"] },
    /** The replica that introduced it, when it was made from a ticket. */
    introducedBy: string,
    /** The server of the deployment whose own replica it is: removed from that server, not retired. */
    heldBy: object({ serverId: string, name: string }),
  },
  ["instanceId", "createdAt", "thisReplica", "status"],
);

export const ReplicaList: Schema = object(
  {
    replicas: { type: "array", items: Replica },
    /** This replica can't show it holds everything another replica purged; it takes no writes until it is resynced. */
    stale: boolean,
    /** The replica whose sync found this replica stale, while stale. */
    staleSource: string,
    /** This replica's own purge horizon; 0 if it has never purged. */
    purgedThrough: { type: "integer", minimum: 0 },
  },
  ["replicas", "stale", "purgedThrough"],
);

/** The lists of a database's ACL. */
export const AclLists: Schema = object({ admins: names, creators: names, writers: names, readers: names, noAccess: names });

export const Acl: Schema = object({
  admins: names,
  creators: names,
  writers: names,
  readers: names,
  noAccess: names,
  version: string,
  createdAt: timestamp,
  createdBy: string,
  updatedAt: timestamp,
  updatedBy: string,
});

export const DocumentAccess: Schema = object({ read: boolean, update: boolean, delete: boolean });

export const Document: Schema = object({
  id: string,
  /** The document's own ID for a document with no parent. */
  parentId: string,
  version: string,
  deleted: boolean,
  content: Content,
  fieldTypes: FieldTypes,
  readers: names,
  writers: names,
  createdAt: timestamp,
  createdBy: string,
  updatedAt: timestamp,
  updatedBy: string,
  /** The instance ID of the replica it was last changed on. */
  updatedOn: string,
  /** Whether it has conflict versions to resolve. */
  inConflict: boolean,
  access: DocumentAccess,
});

export const NewDocument: Schema = object(
  { content: Content, fieldTypes: FieldTypes, readers: names, writers: names, parentId: string },
  ["content"],
);

export const DocumentChange: Schema = object({ content: Content, fieldTypes: FieldTypes, readers: names, writers: names }, ["content"]);

export const SavedDocument: Schema = object({ document: Document, editedThroughConflict: boolean });

/** What a delete or a resolve reports. */
export const Written: Schema = object({ editedThroughConflict: boolean });

export const FindRequest: Schema = object(
  {
    filter: FindFilter,
    limit: { type: "integer", minimum: 1, maximum: PAGE_LIMIT.max, default: PAGE_LIMIT.default },
    after: { type: "string", description: "The next value of the page before" },
  },
  [],
);

export const DocumentPage: Schema = object({
  documents: { type: "array", items: Document },
  /** Pass as "after" for the next page; null on the last page. */
  next: nullableString,
});

export const ConflictVersion: Schema = object({ document: Document, isPrimary: boolean, authorized: boolean, deleted: boolean });

export const Conflict: Schema = object({
  primaryId: string,
  version: string,
  /** The versions the person may read. */
  versions: { type: "array", items: ConflictVersion },
});

/** One of three ways to resolve a conflict. */
export const Resolution: Schema = {
  description: "one of { chooseId }, { content, fieldTypes?, readers?, writers? } or { delete: true }",
  oneOf: [
    object({ chooseId: string }),
    object({ content: Content, fieldTypes: FieldTypes, readers: names, writers: names }, ["content"]),
    object({ delete: { const: true } }),
  ],
};

// ---------------------------------------------------------------------------
// The server's settings and status, for server admins

const integer: Schema = { type: "integer" };

/** Every setting but the client secret, as stored. Values are checked by the route, as "config set" checks them. */
export const ServerSettings: Schema = object({
  serverName: string,
  publicUrl: string,
  listen: string,
  tls: { oneOf: [{ type: "null" }, object({ certFile: { type: "string", minLength: 1, maxLength: 4096 }, keyFile: { type: "string", minLength: 1, maxLength: 4096 } })] },
  trustProxy: boolean,
  oidcIssuer: string,
  oidcClientId: string,
  sessionIdleMinutes: integer,
  sessionMaxDays: integer,
  serverDbPurgeAfterDays: integer,
  maintenanceHour: integer,
  /** An IANA time zone, or null for the server's own. */
  maintenanceTimeZone: nullableString,
  /** Ask github.com about once a day whether a newer version is published. */
  updateCheck: boolean,
  /** How many finished backup sets to keep, 1 to 365. */
  backupKeep: integer,
  /** How often, in seconds, this server syncs over each link it runs with another server, 10 to 3600. */
  syncIntervalSeconds: integer,
  /** Web apps on other addresses whose pages may call the API with the person's session: exact origins such as https://app.example.org, at most 50. */
  allowedOrigins: { type: "array", items: { type: "string", minLength: 1, maxLength: 2000 } },
});

export const ServerSettingsChange: Schema = object(
  {
    ...(ServerSettings["properties"] as Record<string, Schema>),
    /** Use a plain http publicUrl or oidcIssuer that leaves this machine anyway. */
    allowPlainHttp: boolean,
  },
  // allowedOrigins may be left out: it is then kept as saved.
  (ServerSettings["required"] as string[]).filter((key) => key !== "allowedOrigins"),
);

export const ServerSettingsView: Schema = object({
  /** As saved: what the server uses from its next start. */
  saved: ServerSettings,
  /** As in effect now: the live settings take effect when saved, the rest at restart. */
  running: ServerSettings,
  /** About the saved allowedOrigins: otherSite (browsers won't send the session cookie with its calls), plainHttp (its pages can be changed on the way). Saving is allowed with them. */
  allowedOriginWarnings: {
    type: "array",
    items: object({ origin: string, reason: { type: "string", enum: ["otherSite", "plainHttp"] }, message: string }),
  },
  /** The settings that take effect only at restart. */
  restartKeys: { type: "array", items: string },
  clientSecretSet: boolean,
  /** Whether the client secret was replaced since the server started: the new one is used from the next start. */
  clientSecretWaiting: boolean,
  /** The listen address given when the server was started (start --listen, as the Docker image does), which the listen setting doesn't change; null when the setting is used. */
  listenFixed: nullableString,
  /** The certificate in use, when the server serves HTTPS itself: when it stops being valid (null if unreadable). */
  certificate: { oneOf: [{ type: "null" }, object({ validUntil: { type: ["string", "null"], format: "date-time" } })] },
  /** Whether Restart can be used: something starts the server again when it exits (CROMDB_RESTART_ON_EXIT=1). */
  canRestart: boolean,
  /** The server's own time zone, used when maintenanceTimeZone is null; null if unknown (then UTC). */
  serverTimeZone: nullableString,
  /** The last maintenance run, if any: when, and whether every database went well. */
  lastMaintenance: { oneOf: [{ type: "null" }, object({ at: timestamp, ok: boolean })] },
});

export const ClientSecretChange: Schema = object({ secret: { type: "string", minLength: 1, maxLength: 4096 } });

export const Restarting: Schema = object({ restarting: { const: true } });

export const MaintenanceResult: Schema = object(
  {
    databaseId: string,
    /** "the server database", "the directory", or database "<name>". */
    what: string,
    /** When its step ended. */
    at: timestamp,
    ok: boolean,
    tombstones: integer,
    entries: integer,
    compactedAt: timestamp,
    error: string,
    /** Why it was left alone: a replica that takes no changes. */
    skipped: string,
  },
  ["databaseId", "what", "at", "ok"],
);

/** A file system's size and free space, in bytes. */
export const Space: Schema = object({ totalBytes: integer, freeBytes: integer });

// ---------------------------------------------------------------------------
// A database's backups and the versions recovered from old files

/** A database's backups the server keeps: in backup sets, and the files restores replaced. */
export const DatabaseBackups: Schema = object({
  backups: {
    type: "array",
    items: object({
      /** The set's name. */
      set: string,
      finishedAt: timestamp,
      bytes: integer,
      /** The instance ID of the replica it is a backup of. */
      instanceId: string,
      /** A backup of the replica the server holds now: it has nothing this replica doesn't, so there is nothing to recover from it. */
      ofThisReplica: boolean,
    }),
  },
  replaced: { type: "array", items: object({ name: string, keptAt: timestamp, bytes: integer }) },
  /** Pending suspects, counted up to the cap. */
  suspects: integer,
  suspectsCapped: boolean,
  /** How many of those counted are versions that look the same to a sync as the ones here (sameClock). */
  sameClock: integer,
});

/** Where to recover from: a backup in a backup set, or a file a restore replaced. */
export const RecoverRequest: Schema = {
  oneOf: [object({ set: { type: "string", minLength: 1, maxLength: 200 } }), object({ replaced: { type: "string", minLength: 1, maxLength: 300 } })],
};

/** What a recover found. */
export const Recovered: Schema = object({
  /** New suspects: versions only the old file had. */
  suspects: integer,
  /** Versions this replica already had, or had something after. */
  known: integer,
  /** Versions an earlier recover already compared, left as they were. */
  seen: integer,
});

export const Suspect: Schema = object(
  {
    /** Opaque: pass it back as it is, in the path. */
    key: string,
    documentId: string,
    /** "absent": not in this replica, so accepting may bring back a document someone deleted; "concurrent": a version this replica never superseded; "deleted": the old file deleted the document, which is live here. */
    reason: { enum: ["absent", "concurrent", "deleted"] },
    /** The instance ID of the replica it was recovered from, or that a sync brought it from. */
    from: string,
    /** The server whose replica that is, if one of the deployment has it now. */
    fromName: string,
    recoveredAt: timestamp,
    /** The old file's version. For a deletion, deleted is true and content is empty. */
    document: Document,
    /** Everything this replica holds of the document now, as one version, or null if it holds nothing: send it as ifVersion when accepting. */
    current: nullableString,
    /** The document as this replica holds it now, when you can read it. */
    currentDocument: Document,
    /**
     * A sync brought it: two servers hold different versions of the document
     * that look the same to a sync, so each keeps its own until someone
     * chooses. Accepting or discarding it here settles it on every server.
     */
    sameClock: boolean,
  },
  ["key", "documentId", "reason", "from", "recoveredAt", "document", "current", "sameClock"],
);

/** Access lists other than the ones in force that this replica knows of. */
export const AccessDifference: Schema = object(
  {
    /** "joined": an old file put back here had them when its replica joined the others again; the others' lists are in force. "synced": another server has them as its lists, and no sync can tell which are later; saving the lists settles it. */
    why: { enum: ["joined", "synced"] },
    /** The instance ID of the replica that has or had them. */
    from: string,
    /** The server whose replica that is, if one of the deployment has it now. */
    fromName: string,
    at: timestamp,
    lists: AclLists,
  },
  ["why", "from", "at", "lists"],
);
export const AccessDifferences: Schema = object({ differences: { type: "array", items: AccessDifference } });

export const SuspectPage: Schema = object({ suspects: { type: "array", items: Suspect }, next: nullableString });

export const SuspectAccept: Schema = object({ ifVersion: string }, []);

export const SuspectAcceptContent: Schema = object({ ifVersion: string, content: Content, fieldTypes: FieldTypes, readers: names, writers: names }, ["content"]);

/** What making a backup the live replica did. */
export const Adopted: Schema = object({ instanceId: string, retired: string });

/** A finished backup set in the backups folder. */
export const BackupSet: Schema = object({
  /** The set's folder name: when its run started, in UTC. */
  name: string,
  /** What made it: the daily maintenance, Back up now, or the backup command. */
  trigger: { enum: ["scheduled", "manual", "command"] },
  startedAt: timestamp,
  finishedAt: timestamp,
  /** Every file in it, added up. */
  bytes: integer,
  /** The databases in it; the server database and the directory are always in it too. */
  databases: integer,
  /** Databases skipped, and why. */
  skipped: { type: "array", items: object({ databaseId: string, name: string, reason: string }) },
});

/** The last backup run: when it ended, and whether it made a set. */
export const BackupRun: Schema = object(
  {
    at: timestamp,
    ok: boolean,
    trigger: { enum: ["scheduled", "manual", "command"] },
    /** The set it made. */
    name: string,
    bytes: integer,
    /** How many databases it skipped. */
    skipped: integer,
    /** Why it failed. */
    error: string,
  },
  ["at", "ok", "trigger"],
);

/** A backup run under way. */
export const BackupStart: Schema = object({
  running: { const: true },
  trigger: { enum: ["scheduled", "manual", "command"] },
  startedAt: timestamp,
  /** The set it is writing. */
  name: string,
});

/** A finished set, with the databases in it. */
export const BackupSetDetail: Schema = object({
  ...(BackupSet["properties"] as Record<string, Schema>),
  /**
   * Every database in the set, with whether the server has it now, and the
   * other servers that hold it: one they hold isn't put back in place, it
   * gets a new replica from one of them, then is recovered from the set.
   */
  contents: {
    type: "array",
    items: object({ databaseId: string, name: string, bytes: integer, onServer: boolean, otherHolders: { type: "array", items: object({ serverId: string, name: string }) } }),
  },
});

export const DatabaseRestoreRequest: Schema = object({ databaseId: { type: "string", minLength: 1, maxLength: 200 } });

/** What restoring one database did. */
export const DatabaseRestored: Schema = object({
  databaseId: string,
  name: string,
  /** The restored replica's new instance ID. */
  instanceId: string,
  /** The instance ID retired in it: the replica it was a backup of. */
  retired: string,
  /** Where the file it replaced is kept, in the data directory, for 30 days; null if there was none. */
  replaced: nullableString,
  /** Whether the server didn't have the database, and now does. */
  registered: boolean,
});

/**
 * A database the newest set skipped that the server still has: the sets
 * that hold its newest backupKeep backups are kept past backupKeep's count
 * until a newer set includes it again. cause is as it is now: "read-only"
 * (its replica is retired, rewound or a backup put in place; state says
 * which), "unavailable" (the server couldn't open it; reason says why) or
 * "other" (its backup failed, or it was fixed since; reason is the set's).
 */
export const SkippedDatabase: Schema = object({
  databaseId: string,
  name: string,
  cause: { enum: ["read-only", "unavailable", "other"] },
  state: { type: ["string", "null"], enum: ["backup", "rewound", "retired", null] },
  reason: string,
  /** How many backups of it are kept. */
  kept: integer,
  /** The sets kept for it, newest first. */
  sets: { type: "array", items: string },
});

export const BackupList: Schema = object({
  /** Whether the server has a backups folder. Without one, backups are off. */
  enabled: boolean,
  /** The backups folder, as the server sees it (/backups in the container). */
  folder: nullableString,
  /** How many finished sets are kept (the backupKeep setting). */
  keep: integer,
  /** Whether a run is going now. */
  running: boolean,
  /** The run going now, or null. */
  current: { oneOf: [{ type: "null" }, BackupStart] },
  last: { oneOf: [{ type: "null" }, BackupRun] },
  /** The backups folder's file system, or null when backups are off or it can't be read. */
  space: { oneOf: [{ type: "null" }, Space] },
  /** Newest first. */
  sets: { type: "array", items: BackupSet },
  /** The databases the newest set skipped, and the sets kept for them. Empty when backups are off. */
  skippedDatabases: { type: "array", items: SkippedDatabase },
});

export const ServerStatus: Schema = object({
  serverName: string,
  publicUrl: string,
  versions: object({ server: string, driver: string, engine: string }),
  startedAt: timestamp,
  databases: object({
    available: integer,
    /** "since" is when the server tried to open it: at its start. */
    unavailable: { type: "array", items: object({ databaseId: string, name: string, reason: string, since: timestamp }) },
    /** Those with an old file that was put back, until that is dealt with. */
    oldFiles: { type: "array", items: object({ databaseId: string, name: string, oldFile: OldFile, shared: boolean }) },
    /** Those another server found to have gone back: they take no changes until they get a new replica. */
    rewound: { type: "array", items: object({ databaseId: string, name: string }) },
    /** Another server found that this server's directory went back, as when its whole data directory was put back: nothing syncs until it is set up anew. */
    directoryWentBack: boolean,
  }),
  /**
   * The bookmarks that show an old file put back. dataProblem and
   * backupsProblem say why they can't be kept beside the data, or in the
   * backups folder; null where they are kept. Without a backups folder
   * (inBackups false), the whole data directory put back isn't noticed at a
   * start. unchecked: databases whose bookmark was gone at this start, taken
   * as they are.
   */
  bookmarks: object({
    dataProblem: nullableString,
    inBackups: boolean,
    backupsProblem: nullableString,
    unchecked: { type: "array", items: object({ databaseId: string, name: string }) },
  }),
  maintenance: object({
    /** null before the first run. */
    lastRunAt: { type: ["string", "null"], format: "date-time" },
    /** When the next run becomes due; it starts at the hourly check after. */
    nextDueAt: timestamp,
    hour: integer,
    zone: string,
    databases: { type: "array", items: MaintenanceResult },
  }),
  backups: object({
    enabled: boolean,
    last: { oneOf: [{ type: "null" }, BackupRun] },
    /** The backups folder's file system. */
    space: { oneOf: [{ type: "null" }, Space] },
    /** The databases the newest set skipped, and the sets kept for them. Empty when backups are off. */
    skippedDatabases: { type: "array", items: SkippedDatabase },
  }),
  /** The data directory's file system, or null if it can't be read. */
  dataSpace: { oneOf: [{ type: "null" }, Space] },
  /**
   * The update check: off (the setting), pending (not checked yet), current,
   * available (latest is newer, changesUrl lists its changes) or failed
   * (GitHub couldn't be reached; it tries again in a day).
   */
  update: object({
    state: { enum: ["off", "pending", "current", "available", "failed"] },
    checkedAt: { type: ["string", "null"], format: "date-time" },
    latest: nullableString,
    changesUrl: nullableString,
  }),
});

// ---------------------------------------------------------------------------
// Other servers: the routes they call (/api/v0/peer/), and the Servers page

/** What the engine makes and reads as it is (a hello, a batch, a ticket): any JSON object, passed on unchanged. */
export const EngineJson: Schema = { type: "object", description: "the engine's own JSON, passed on unchanged" };

const levels: Schema = object({ min: integer, max: integer });
const shortText: Schema = { type: "string", minLength: 1, maxLength: 2048 };
const nonce: Schema = { type: "string", minLength: 16, maxLength: 64 };

/** What anyone may learn of a server before asking to join its deployment. */
export const PeerInfo: Schema = object({
  serverId: string,
  serverName: string,
  publicUrl: string,
  /** Its key's fingerprint, to compare with what a server admin sees on it. */
  fingerprint: string,
  version: string,
  /** The database levels its driver serves. */
  levels,
  /** The login provider its deployment uses: a joining server uses the same. */
  issuer: string,
  clientId: string,
});

const JoinPayload: Schema = object({
  serverId: shortText,
  name: shortText,
  publicUrl: shortText,
  /** Ed25519, base64url of the DER (SPKI). */
  publicKey: shortText,
  version: shortText,
  levels,
  issuer: shortText,
  at: timestamp,
  nonce,
});

/** A join request: the payload signed with the key it carries. */
export const JoinRequestBody: Schema = object({ payload: JoinPayload, signature: shortText });

export const JoinAccepted: Schema = object({
  requestId: string,
  expiresAt: timestamp,
  /** The server asked: its ID, name, address and key fingerprint, for the joining server's screen. */
  serverId: string,
  name: string,
  publicUrl: string,
  fingerprint: string,
});

/** A joining server's question: how its request stands, signed with its key. */
export const JoinStatusRequest: Schema = object({ payload: object({ requestId: shortText, serverId: shortText, at: timestamp, nonce }), signature: shortText });

export const Approval: Schema = object({
  deploymentId: string,
  directoryDatabaseId: string,
  /** The ticket for the joining server's replica of the directory: single use. */
  ticket: EngineJson,
  linkId: string,
  /** The token for its link to the server that approved it. */
  token: string,
  peer: object({ serverId: string, name: string, publicUrl: string, publicKey: string }),
});

export const JoinStatus: Schema = object({ state: { enum: ["pending", "approved", "refused"] }, reason: string, approval: Approval }, ["state"]);

/** A server's request for a token for a link it runs to the server asked, signed with its key. */
export const TokenRequest: Schema = object({ payload: object({ serverId: shortText, peer: shortText, at: timestamp, nonce }), signature: shortText });

export const LinkToken: Schema = object({ linkId: string, token: string });

export const PeerStatus: Schema = object({ serverId: string, deploymentId: string, version: string, levels });

export const SyncHello: Schema = object({ hello: EngineJson });
export const ExportRequest: Schema = object({ since: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 1000 } });
export const SyncBatch: Schema = object({ batch: EngineJson });
export const PositionRequest: Schema = object({ sourceInstanceId: shortText });
export const SyncPosition: Schema = object({ since: integer });
export const SyncApplied: Schema = object({ applied: integer, skipped: integer, toSeq: integer, hasMore: boolean });

/** How the rounds over a link this server runs went, since it started. */
export const LinkSync: Schema = object({
  lastAttemptAt: { type: ["string", "null"], format: "date-time" },
  lastSuccessAt: { type: ["string", "null"], format: "date-time" },
  /** Whether the last round reached the other server; null before the first. */
  reachable: { type: ["boolean", "null"] },
  /** Since when reachable has been as it is. */
  since: { type: ["string", "null"], format: "date-time" },
  /**
   * Why the last round failed: failure "unreachable", "refused" (code
   * says why), "revoked" (the other server revoked the link, or this one
   * was removed), "tooLarge" (a proxy refused a body), "notApi", "engine"
   * (the database refused: code), or "fault".
   */
  error: { oneOf: [{ type: "null" }, object({ failure: string, code: nullableString, message: string })] },
  /** Changes moved by the last round. */
  received: integer,
  sent: integer,
  running: boolean,
  /** Each database both servers hold, as the last round left it; error as above, code the engine's when it refused. */
  databases: {
    type: "array",
    items: object({ databaseId: string, name: string, error: { oneOf: [{ type: "null" }, object({ failure: string, code: nullableString, message: string })] }, received: integer, sent: integer }),
  },
  /** Rounds failed in a row. After failures the next round waits 1, 2, 4 ... minutes, up to 15, and never less than the sync interval. */
  failures: integer,
  /** When the next round runs by itself; Sync now runs one at once. */
  nextAt: { type: ["string", "null"], format: "date-time" },
});

export const ServerLink: Schema = object({
  linkId: string,
  /** The server that makes every call, and the server it calls. */
  runner: string,
  peer: string,
  status: { enum: ["active", "revoked"] },
  createdAt: timestamp,
  /** This server runs it, so it can be synced from here. */
  runHere: boolean,
  /** The address this server calls is plain http:// off this machine: not encrypted. Only when runHere. */
  plainHttp: boolean,
  /** Only when runHere: null before the first round since this server started. */
  sync: { oneOf: [{ type: "null" }, LinkSync] },
  /**
   * Only when the other server runs it: when it last called this server
   * over it since this server started, and how many changes this server
   * applied from it in that round; null before the first call.
   */
  served: { oneOf: [{ type: "null" }, object({ lastAt: timestamp, received: integer })] },
});

const Removal: Schema = object({ at: timestamp, by: string, on: string });

export const ServerEntry: Schema = object({
  serverId: string,
  name: string,
  publicUrl: string,
  fingerprint: string,
  version: string,
  /** Its version isn't this server's: an upgrade is due somewhere. */
  versionDiffers: boolean,
  joinedAt: timestamp,
  approvedBy: string,
  removed: { oneOf: [{ type: "null" }, Removal] },
  self: boolean,
  /** It is the directory's home (or claims it, while a takeover is pending). */
  directoryHome: boolean,
  /** The links between this server and that one, either way. */
  links: { type: "array", items: ServerLink },
  /**
   * Of the databases this server and that one both hold, the one with the
   * fewest days left before this server's replica may go stale: its
   * purgeAfterDays less the days since this server last took another
   * server's changes of it. null when they share none.
   */
  daysLeft: { oneOf: [{ type: "null" }, object({ days: integer, databaseId: string, name: string })] },
});

export const PendingJoin: Schema = object({
  requestId: string,
  serverId: string,
  name: string,
  publicUrl: string,
  /** Where the request came from. */
  address: string,
  version: string,
  versionDiffers: boolean,
  fingerprint: string,
  receivedAt: timestamp,
  expiresAt: timestamp,
});

export const DirectoryHome: Schema = object({
  /** The home's serverId, as the merged record says. */
  home: string,
  generation: integer,
  kind: { enum: ["start", "move", "takeover", "confirm"] },
  at: timestamp,
  /**
   * Where this server stands: "home"; "pending" (it took the home over and
   * waits for every other server to acknowledge it, see waitingFor);
   * "elsewhere"; "lost" (its takeover lost to another server's).
   */
  state: { enum: ["home", "pending", "elsewhere", "lost"] },
  /** While pending: the servers that haven't acknowledged the takeover yet. */
  waitingFor: { type: "array", items: string },
  /** The home's server was removed: another server may take the home over. */
  homeRemoved: boolean,
});

/** A database, or the directory, whose changes wait for a first sync since this server started. */
export const HeldWrites: Schema = object({
  databaseId: string,
  name: string,
  directory: boolean,
  /** The servers that hold it: a sync with any one of them ends the wait. */
  holders: { type: "array", items: string },
});

export const ServersView: Schema = object({
  serverId: string,
  fingerprint: string,
  /** This server was removed from the deployment: it no longer syncs. */
  removed: boolean,
  /** null only before the directory has its deployment record. */
  directoryHome: { oneOf: [{ type: "null" }, DirectoryHome] },
  servers: { type: "array", items: ServerEntry },
  joinRequests: { type: "array", items: PendingJoin },
  syncIntervalSeconds: integer,
  /** What waits for a first sync since this server started: the directory (directory true) and databases other servers hold. */
  writesHeld: { type: "array", items: HeldWrites },
});

/** Takes writes now: one database (the directory by its database ID), or all when databaseId is left out. */
export const TakeWrites: Schema = object({ databaseId: string }, []);
export const WritesTaken: Schema = object({ released: { type: "array", items: HeldWrites } });

export const LinkRequest: Schema = object({ address: { type: "string", minLength: 1, maxLength: 2048 } }, []);
export const ServerRemoved: Schema = object({
  server: ServerEntry,
  /** It was the directory's home: offer to take that over here. */
  directoryHome: boolean,
  /** The databases it was the home of: those held here can be taken over here, the others on a server that holds them. */
  databases: { type: "array", items: object({ databaseId: string, name: string, heldHere: boolean, holders: { type: "array", items: string } }) },
});

/** A database of the deployment, as the catalog and the servers' records say: for server admins. */
export const CatalogEntry: Schema = object({
  databaseId: string,
  name: string,
  createdAt: timestamp,
  createdBy: string,
  /** This server holds it. */
  here: boolean,
  home: DatabaseHome,
  /** The servers that hold it, with their replica's instance ID. */
  holders: { type: "array", items: object({ serverId: string, name: string, publicUrl: string, instanceId: string }) },
});

export const CatalogList: Schema = object({ databases: { type: "array", items: CatalogEntry } });
export const AddDatabase: Schema = object({ serverId: shortText });
/** "delivered": sent to it now; "collect": kept here until its next round with this server. */
export const DatabaseAdded: Schema = object({ delivery: { enum: ["delivered", "collect"] } });
/** replaces: for the receiver's replica with this instance ID, which it asked the caller for. hello: the caller's, taken with the ticket, sent only to a server that asked for it. */
export const TicketDelivery: Schema = object({ databaseId: shortText, ticket: EngineJson, replaces: shortText, hello: EngineJson }, ["databaseId", "ticket"]);
/** replaces: the caller's replica, to join again or be replaced; this server retires that identity first. anyway: even if this server's own replica is from an old file. */
export const TicketRequest: Schema = object({ databaseId: shortText, replaces: shortText, anyway: boolean }, ["databaseId"]);
/** hello: this server's for that database, taken with the ticket. Servers up to 0.7.1 send none. */
export const TicketAnswer: Schema = object({ ticket: EngineJson, hello: EngineJson }, ["ticket"]);
export const TicketReceived: Schema = object({ databaseId: string });
export const TicketList: Schema = object({
  tickets: { type: "array", items: object({ databaseId: string, ticket: EngineJson }) },
  /** The tickets this server asks of the caller (which runs the link), each for this server's replica replaces; hello: with the caller's hello. */
  wanted: { type: "array", items: object({ databaseId: string, replaces: string, hello: boolean }) },
});

/** "now": it is done; "waiting": it comes in the next round of the server asked, which runs the link. */
export const NewReplicaMade: Schema = object({
  from: string,
  fromName: string,
  delivery: { enum: ["now", "waiting"] },
  /** This server's replica joined the others with all it holds, and nothing is left to do. false while waiting, or when an empty replica took its place. */
  joined: boolean,
  /** Where the old file is kept (30 days), to recover from, when an empty replica took its place; else null. */
  replaced: nullableString,
});
export const HomeMove: Schema = object({ serverId: shortText });

/** What a server waiting to join a deployment shows, to anyone. */
export const Joining: Schema = object({
  /** asking: sending its request; waiting: for a server admin there; refused; approved: finishing. */
  state: { enum: ["asking", "waiting", "refused", "approved"] },
  since: timestamp,
  server: object({ name: string, publicUrl: string, fingerprint: string }),
  joining: object({ address: string, serverId: nullableString, name: nullableString, publicUrl: nullableString, fingerprint: nullableString }),
  reason: nullableString,
  lastError: nullableString,
});

/** Names for openapi.json's components.schemas. */
export const NAMED_SCHEMAS: Readonly<Record<string, Schema>> = {
  Error: ErrorBody,
  Health,
  Me,
  About,
  PersonCard,
  PersonCards,
  Person,
  Login,
  PeoplePage,
  ServerAdminChange,
  NewInvitation,
  Access,
  Database,
  UnavailableDatabase,
  DatabaseList,
  NewDatabase,
  DatabaseSummary,
  DatabaseSettings,
  DatabaseSettingsChange,
  Replica,
  ReplicaList,
  AclLists,
  Acl,
  DocumentAccess,
  Document,
  NewDocument,
  DocumentChange,
  SavedDocument,
  Written,
  FindRequest,
  DocumentPage,
  ConflictVersion,
  Conflict,
  Resolution,
  ServerSettings,
  ServerSettingsChange,
  ServerSettingsView,
  ClientSecretChange,
  Restarting,
  MaintenanceResult,
  Space,
  DatabaseBackups,
  AccessDifference,
  AccessDifferences,
  RecoverRequest,
  Recovered,
  Suspect,
  SuspectPage,
  SuspectAccept,
  SuspectAcceptContent,
  Adopted,
  BackupSet,
  BackupRun,
  BackupStart,
  BackupSetDetail,
  DatabaseRestoreRequest,
  DatabaseRestored,
  SkippedDatabase,
  BackupList,
  OldFile,
  ServerStatus,
  PeerInfo,
  JoinRequestBody,
  JoinAccepted,
  JoinStatusRequest,
  Approval,
  JoinStatus,
  TokenRequest,
  LinkToken,
  PeerStatus,
  SyncHello,
  ExportRequest,
  SyncBatch,
  PositionRequest,
  SyncPosition,
  SyncApplied,
  LinkSync,
  ServerLink,
  ServerEntry,
  PendingJoin,
  DirectoryHome,
  ServersView,
  LinkRequest,
  ServerRemoved,
  CatalogEntry,
  CatalogList,
  AddDatabase,
  DatabaseAdded,
  TicketDelivery,
  TicketRequest,
  TicketAnswer,
  TicketList,
  TicketReceived,
  NewReplicaMade,
  DatabaseHome,
  HomeMove,
  Joining,
};

/** Schemas open on purpose: user data, which any JSON object fits. */
export const OPEN_SCHEMAS: readonly Schema[] = [EngineJson, Content, FieldTypes, (FindFilter["properties"] as Readonly<Record<string, Schema>>)["where"] as Schema];

/** Query parameters: each one optional, as text. */
export const peopleQuery: Record<string, Schema> = {
  q: { type: "string", maxLength: 320, description: "Text in the email or display name, any case" },
  status: { enum: [...STATUSES] },
  limit: { type: "integer", minimum: 1, maximum: PAGE_LIMIT.max, default: PAGE_LIMIT.default },
  after: { type: "string", maxLength: 2000, description: "The next value of the page before" },
};
export const cardsQuery: Record<string, Schema> = {
  ids: { type: "string", maxLength: 10_000, description: `Person IDs, separated by commas; at most ${CARDS_LIMIT}` },
};
export const invitationsQuery: Record<string, Schema> = {
  q: peopleQuery["q"] as Schema,
  limit: peopleQuery["limit"] as Schema,
  after: peopleQuery["after"] as Schema,
};

/** The error codes the API returns, with their HTTP status. */
export const ERROR_STATUS = {
  INVALID_INPUT: 400,
  UNAUTHENTICATED: 401,
  ACCESS_DENIED: 403,
  BAD_ORIGIN: 403,
  NOT_FOUND: 404,
  PERSON_EXISTS: 409,
  NOT_INVITED: 409,
  LAST_ADMIN: 409,
  READ_ONLY: 409,
  NOT_SUPERVISED: 409,
  BACKUPS_OFF: 409,
  BACKUP_NO_SPACE: 507,
  RESTORE_REFUSED: 409,
  RETIRE_REFUSED: 409,
  RECOVER_REFUSED: 409,
  ADOPT_REFUSED: 409,
  STALE_VERSION: 412,
  TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  IF_MATCH_REQUIRED: 428,
  INTERNAL: 500,
  DATABASE_RESTORING: 503,
  JOINING: 503,
  SYNC_PENDING: 503,
  PEER_UNAUTHENTICATED: 401,
  PEER_REVOKED: 401,
  RATE_LIMITED: 429,
  JOIN_REFUSED: 409,
  SYNC_REFUSED: 409,
  NOT_RUNNER: 409,
  NOT_HOME: 409,
  HOME_NOT_REMOVED: 409,
  SERVER_REMOVED: 409,
  NOT_ALLOWED: 409,
  LINK_EXISTS: 409,
  LINK_NEEDED: 409,
  ALREADY_HELD: 409,
  PEER_UNREACHABLE: 502,
  PEER_FAILED: 502,
} as const;

/** The seconds a client is asked to wait before trying again (Retry-After), by code. */
export const RETRY_AFTER: Partial<Record<ErrorCode, number>> = { DATABASE_RESTORING: 1, JOINING: 5, SYNC_PENDING: 10 };
export type ErrorCode = keyof typeof ERROR_STATUS;
