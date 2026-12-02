// The deployment's servers, as the directory records them: one document per
// server, one per link between two servers, and the deployment's own record,
// which holds the directory's home. Replicated with the people. Pure: the
// documents' shapes and how versions of one merge.
//
// Who writes what: a server's record is made by the server that approves its
// join; afterwards the server keeps its own name, address, version and home
// marks up to date, and any server may mark it removed. A link's record is
// written by the server that runs it, and revoked by the one it calls.

import type { FieldTypes, JsonObject, JsonValue } from "@cromdb/driver";
import { compareStrings, compareTimes, isIsoTime } from "../text.js";
import { canonicalJson } from "./merge.js";
import { mergeHomeTwo, mergeMarks, readHomeMark, readHomeRecord, type HomeMark, type HomeRecord } from "./home.js";

export const SERVER_SCHEMA = 1;

/** The key of the directory's own home in a server's home marks. */
export const DIRECTORY_HOME = "directory";

export interface Removal {
  readonly at: string;
  /** The person ID that removed it, or "console". */
  readonly by: string;
  /** The serverId of the server it was removed on. */
  readonly on: string;
}

export interface ServerRecord {
  readonly serverId: string;
  readonly name: string;
  readonly nameAt: string;
  /** Where people and other servers reach it. */
  readonly publicUrl: string;
  readonly publicUrlAt: string;
  /** Its Ed25519 public key, base64url of the DER (SPKI). */
  readonly publicKey: string;
  /** The server version it last ran, and the database levels its driver serves. */
  readonly version: string;
  readonly levels: { readonly min: number; readonly max: number };
  readonly versionAt: string;
  readonly joinedAt: string;
  /** Who approved the join (a person ID, or "setup" for the server that started the deployment), and on which server. */
  readonly approvedBy: string;
  readonly approvedOn: string;
  /** The instance ID of its replica of the directory. */
  readonly directoryInstanceId: string;
  readonly removed: Removal | null;
  /** Its marks of each home it knows: "directory", and database IDs. */
  readonly homes: Readonly<Record<string, HomeMark>>;
  /** The databases it holds a replica of, by databaseId: the replica's instance ID. Written by the server itself. */
  readonly holds: Readonly<Record<string, string>>;
  readonly holdsAt: string;
  readonly changedAt: string;
  readonly changedOn: string;
}

/** A database of the deployment, in the catalog: which servers hold it is in their own records. */
export interface CatalogRecord {
  readonly databaseId: string;
  readonly name: string;
  readonly nameAt: string;
  readonly createdAt: string;
  /** A person ID. */
  readonly createdBy: string;
  /** The serverId it was created on. */
  readonly createdOn: string;
  /** Its home: the one server that may change its access lists and name. */
  readonly home: HomeRecord;
  /**
   * Replicas another server removed (retired), by instance ID. The engine
   * refuses a retired replica's sync, so it learns of its removal here: its
   * server takes the database off.
   */
  readonly retired: Readonly<Record<string, Removal>>;
}

export const LINK_STATUSES = ["active", "revoked"] as const;
export type LinkStatus = (typeof LINK_STATUSES)[number];

/** A link: the runner calls the peer for both directions of every round. */
export interface LinkRecord {
  readonly linkId: string;
  readonly runner: string;
  readonly peer: string;
  readonly createdAt: string;
  /** A person ID, or "join" for the link a join makes. */
  readonly createdBy: string;
  readonly status: LinkStatus;
  readonly statusAt: string;
  readonly statusBy: string;
  readonly changedAt: string;
  readonly changedOn: string;
}

export interface DeploymentRecord {
  readonly deploymentId: string;
  /** The directory's home. */
  readonly home: HomeRecord;
}

function has(object: JsonObject, key: string): JsonValue | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The document type ("server", "link", "deployment") of a directory document's content. */
export function recordType(content: JsonObject): string | undefined {
  const type = has(content, "type");
  return typeof type === "string" ? type : undefined;
}

function readRemoval(value: JsonValue | undefined): Removal | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const at = has(value, "at");
  const by = has(value, "by");
  const on = has(value, "on");
  return isIsoTime(at) && typeof by === "string" && typeof on === "string" ? { at, by, on } : undefined;
}

export function readServer(content: JsonObject): ServerRecord | undefined {
  if (has(content, "type") !== "server" || has(content, "schema") !== SERVER_SCHEMA) return undefined;
  const text = (key: string) => {
    const value = has(content, key);
    return typeof value === "string" ? value : undefined;
  };
  const time = (key: string) => {
    const value = has(content, key);
    return isIsoTime(value) ? value : undefined;
  };
  const levelsValue = has(content, "levels");
  const levels =
    isObject(levelsValue) && typeof has(levelsValue, "min") === "number" && typeof has(levelsValue, "max") === "number"
      ? { min: has(levelsValue, "min") as number, max: has(levelsValue, "max") as number }
      : undefined;
  const holdsValue = has(content, "holds");
  const holds: Record<string, string> = {};
  if (isObject(holdsValue)) {
    for (const key of Object.keys(holdsValue)) {
      const instance = holdsValue[key];
      if (typeof instance === "string") holds[key] = instance;
    }
  }
  const holdsAtValue = has(content, "holdsAt");
  const homesValue = has(content, "homes");
  const homes: Record<string, HomeMark> = {};
  if (isObject(homesValue)) {
    for (const key of Object.keys(homesValue)) homes[key] = readHomeMark(homesValue[key]);
  }
  const record = {
    serverId: text("serverId"),
    name: text("name"),
    nameAt: time("nameAt"),
    publicUrl: text("publicUrl"),
    publicUrlAt: time("publicUrlAt"),
    publicKey: text("publicKey"),
    version: text("version"),
    levels,
    versionAt: time("versionAt"),
    joinedAt: time("joinedAt"),
    approvedBy: text("approvedBy"),
    approvedOn: text("approvedOn"),
    directoryInstanceId: text("directoryInstanceId"),
    removed: readRemoval(has(content, "removed")),
    homes,
    holds,
    // Records written before servers held databases of each other have none.
    holdsAt: isIsoTime(holdsAtValue) ? holdsAtValue : time("joinedAt"),
    changedAt: time("changedAt"),
    changedOn: text("changedOn"),
  };
  return Object.values(record).some((value) => value === undefined) ? undefined : (record as ServerRecord);
}

export function serverContent(record: ServerRecord): { content: JsonObject; fieldTypes: FieldTypes } {
  const homes: JsonObject = {};
  for (const [key, mark] of Object.entries(record.homes)) {
    homes[key] = {
      ...(mark.ack === undefined ? {} : { ack: { generation: mark.ack.generation, home: mark.ack.home } }),
      ...(mark.tookOver === undefined ? {} : { tookOver: mark.tookOver }),
    };
  }
  const content: JsonObject = {
    type: "server",
    schema: SERVER_SCHEMA,
    serverId: record.serverId,
    name: record.name,
    nameAt: record.nameAt,
    publicUrl: record.publicUrl,
    publicUrlAt: record.publicUrlAt,
    publicKey: record.publicKey,
    version: record.version,
    levels: { min: record.levels.min, max: record.levels.max },
    versionAt: record.versionAt,
    joinedAt: record.joinedAt,
    approvedBy: record.approvedBy,
    approvedOn: record.approvedOn,
    directoryInstanceId: record.directoryInstanceId,
    removed: record.removed === null ? null : { at: record.removed.at, by: record.removed.by, on: record.removed.on },
    homes,
    holds: { ...record.holds },
    holdsAt: record.holdsAt,
    changedAt: record.changedAt,
    changedOn: record.changedOn,
  };
  const fieldTypes: Record<string, "datetime"> = {};
  for (const key of ["nameAt", "publicUrlAt", "versionAt", "joinedAt", "holdsAt", "changedAt"]) fieldTypes[`/${key}`] = "datetime";
  if (record.removed !== null) fieldTypes["/removed/at"] = "datetime";
  return { content, fieldTypes };
}

/** The newer of two field values with their times; ties by canonical JSON. */
function newer<T extends object>(a: T, b: T, time: (value: T) => string): T {
  const byTime = compareTimes(time(a), time(b));
  if (byTime !== 0) return byTime > 0 ? a : b;
  return compareStrings(canonicalJson(a), canonicalJson(b)) >= 0 ? a : b;
}

function earlier(a: string, b: string): string {
  return compareTimes(a, b) <= 0 ? a : b;
}

/**
 * Two versions of one server's record, merged: each field the newest by its
 * own time; a removal is never undone (the earliest is kept); home marks
 * merged by home.
 */
export function mergeServerTwo(a: ServerRecord, b: ServerRecord): ServerRecord {
  if (a.serverId !== b.serverId) throw new Error(`Can't merge two servers: ${a.serverId} and ${b.serverId}`);
  const name = newer({ name: a.name, nameAt: a.nameAt }, { name: b.name, nameAt: b.nameAt }, (f) => f.nameAt);
  const url = newer({ publicUrl: a.publicUrl, publicUrlAt: a.publicUrlAt }, { publicUrl: b.publicUrl, publicUrlAt: b.publicUrlAt }, (f) => f.publicUrlAt);
  const version = newer({ version: a.version, levels: a.levels, versionAt: a.versionAt }, { version: b.version, levels: b.levels, versionAt: b.versionAt }, (f) => f.versionAt);
  const joined = newer(
    { joinedAt: a.joinedAt, approvedBy: a.approvedBy, approvedOn: a.approvedOn, publicKey: a.publicKey, directoryInstanceId: a.directoryInstanceId },
    { joinedAt: b.joinedAt, approvedBy: b.approvedBy, approvedOn: b.approvedOn, publicKey: b.publicKey, directoryInstanceId: b.directoryInstanceId },
    (f) => f.joinedAt,
  );
  const removed =
    a.removed === null ? b.removed : b.removed === null ? a.removed : compareTimes(a.removed.at, b.removed.at) !== 0 ? (compareTimes(a.removed.at, b.removed.at) < 0 ? a.removed : b.removed) : compareStrings(canonicalJson(a.removed), canonicalJson(b.removed)) <= 0 ? a.removed : b.removed;
  const homes: Record<string, HomeMark> = {};
  for (const key of new Set([...Object.keys(a.homes), ...Object.keys(b.homes)])) {
    const x = Object.hasOwn(a.homes, key) ? a.homes[key] : undefined;
    const y = Object.hasOwn(b.homes, key) ? b.homes[key] : undefined;
    homes[key] = x === undefined ? (y as HomeMark) : y === undefined ? x : mergeMarks(x, y);
  }
  const holds = newer({ holds: a.holds, holdsAt: a.holdsAt }, { holds: b.holds, holdsAt: b.holdsAt }, (f) => f.holdsAt);
  const changed = newer({ changedAt: a.changedAt, changedOn: a.changedOn }, { changedAt: b.changedAt, changedOn: b.changedOn }, (f) => f.changedAt);
  return { serverId: a.serverId, ...name, ...url, ...version, ...joined, removed, homes, ...holds, ...changed };
}

export function mergeServers(versions: readonly ServerRecord[]): ServerRecord {
  const [first, ...rest] = versions;
  if (first === undefined) throw new Error("No versions to merge");
  return rest.reduce(mergeServerTwo, mergeServerTwo(first, first));
}

export function readLink(content: JsonObject): LinkRecord | undefined {
  if (has(content, "type") !== "link" || has(content, "schema") !== SERVER_SCHEMA) return undefined;
  const text = (key: string) => {
    const value = has(content, key);
    return typeof value === "string" ? value : undefined;
  };
  const time = (key: string) => {
    const value = has(content, key);
    return isIsoTime(value) ? value : undefined;
  };
  const status = text("status");
  const record = {
    linkId: text("linkId"),
    runner: text("runner"),
    peer: text("peer"),
    createdAt: time("createdAt"),
    createdBy: text("createdBy"),
    status: status !== undefined && (LINK_STATUSES as readonly string[]).includes(status) ? (status as LinkStatus) : undefined,
    statusAt: time("statusAt"),
    statusBy: text("statusBy"),
    changedAt: time("changedAt"),
    changedOn: text("changedOn"),
  };
  return Object.values(record).some((value) => value === undefined) ? undefined : (record as LinkRecord);
}

export function linkContent(record: LinkRecord): { content: JsonObject; fieldTypes: FieldTypes } {
  return {
    content: {
      type: "link",
      schema: SERVER_SCHEMA,
      linkId: record.linkId,
      runner: record.runner,
      peer: record.peer,
      createdAt: record.createdAt,
      createdBy: record.createdBy,
      status: record.status,
      statusAt: record.statusAt,
      statusBy: record.statusBy,
      changedAt: record.changedAt,
      changedOn: record.changedOn,
    },
    fieldTypes: { "/createdAt": "datetime", "/statusAt": "datetime", "/changedAt": "datetime" },
  };
}

/** Two versions of one link merged: the newest status, a revocation winning a tie. */
export function mergeLinkTwo(a: LinkRecord, b: LinkRecord): LinkRecord {
  const byTime = compareTimes(a.statusAt, b.statusAt);
  const status = byTime > 0 ? a : byTime < 0 ? b : a.status === "revoked" ? a : b.status === "revoked" ? b : compareStrings(canonicalJson(a), canonicalJson(b)) >= 0 ? a : b;
  const changed = newer({ changedAt: a.changedAt, changedOn: a.changedOn }, { changedAt: b.changedAt, changedOn: b.changedOn }, (f) => f.changedAt);
  return { ...a, createdAt: earlier(a.createdAt, b.createdAt), status: status.status, statusAt: status.statusAt, statusBy: status.statusBy, ...changed };
}

export function mergeLinks(versions: readonly LinkRecord[]): LinkRecord {
  const [first, ...rest] = versions;
  if (first === undefined) throw new Error("No versions to merge");
  return rest.reduce(mergeLinkTwo, first);
}

export function readDeployment(content: JsonObject): DeploymentRecord | undefined {
  if (has(content, "type") !== "deployment" || has(content, "schema") !== SERVER_SCHEMA) return undefined;
  const deploymentId = has(content, "deploymentId");
  const home = readHomeRecord(has(content, "home"));
  return typeof deploymentId === "string" && home !== undefined ? { deploymentId, home } : undefined;
}

export function deploymentContent(record: DeploymentRecord): { content: JsonObject; fieldTypes: FieldTypes } {
  const { home } = record;
  return {
    content: {
      type: "deployment",
      schema: SERVER_SCHEMA,
      deploymentId: record.deploymentId,
      home: { generation: home.generation, home: home.home, kind: home.kind, at: home.at, by: home.by, on: home.on },
    },
    fieldTypes: { "/home/at": "datetime" },
  };
}

export function mergeDeployments(versions: readonly DeploymentRecord[]): DeploymentRecord {
  const [first, ...rest] = versions;
  if (first === undefined) throw new Error("No versions to merge");
  return rest.reduce((a, b) => {
    const home = mergeHomeTwo(a.home, b.home);
    return { deploymentId: compareStrings(a.deploymentId, b.deploymentId) <= 0 ? a.deploymentId : b.deploymentId, home };
  }, first);
}

export function readCatalog(content: JsonObject): CatalogRecord | undefined {
  if (has(content, "type") !== "database" || has(content, "schema") !== SERVER_SCHEMA) return undefined;
  const text = (key: string) => {
    const value = has(content, key);
    return typeof value === "string" ? value : undefined;
  };
  const time = (key: string) => {
    const value = has(content, key);
    return isIsoTime(value) ? value : undefined;
  };
  const record = {
    databaseId: text("databaseId"),
    name: text("name"),
    nameAt: time("nameAt"),
    createdAt: time("createdAt"),
    createdBy: text("createdBy"),
    createdOn: text("createdOn"),
    home: readHomeRecord(has(content, "home")),
    retired: readRetired(has(content, "retired")),
  };
  return Object.values(record).some((value) => value === undefined) ? undefined : (record as CatalogRecord);
}

export function catalogContent(record: CatalogRecord): { content: JsonObject; fieldTypes: FieldTypes } {
  const { home } = record;
  return {
    content: {
      type: "database",
      schema: SERVER_SCHEMA,
      databaseId: record.databaseId,
      name: record.name,
      nameAt: record.nameAt,
      createdAt: record.createdAt,
      createdBy: record.createdBy,
      createdOn: record.createdOn,
      home: { generation: home.generation, home: home.home, kind: home.kind, at: home.at, by: home.by, on: home.on },
      retired: Object.fromEntries(Object.entries(record.retired).map(([instanceId, removal]) => [instanceId, { at: removal.at, by: removal.by, on: removal.on }])),
    },
    fieldTypes: {
      "/nameAt": "datetime",
      "/createdAt": "datetime",
      "/home/at": "datetime",
      ...Object.fromEntries(Object.keys(record.retired).map((instanceId) => [`/retired/${instanceId.replaceAll("~", "~0").replaceAll("/", "~1")}/at`, "datetime" as const])),
    },
  };
}

/** Versions of one database's catalog record merged: the newest name, the home by the home rule. */
export function mergeCatalog(versions: readonly CatalogRecord[]): CatalogRecord {
  const [first, ...rest] = versions;
  if (first === undefined) throw new Error("No versions to merge");
  return rest.reduce((a, b) => {
    const name = newer({ name: a.name, nameAt: a.nameAt }, { name: b.name, nameAt: b.nameAt }, (f) => f.nameAt);
    const created = compareTimes(a.createdAt, b.createdAt) <= 0 ? a : b;
    const retired: Record<string, Removal> = { ...b.retired };
    for (const [instanceId, removal] of Object.entries(a.retired)) {
      const other = retired[instanceId];
      retired[instanceId] = other === undefined || compareTimes(removal.at, other.at) < 0 || (removal.at === other.at && compareStrings(canonicalJson(removal), canonicalJson(other)) < 0) ? removal : other;
    }
    return { ...a, ...name, createdAt: created.createdAt, createdBy: created.createdBy, createdOn: created.createdOn, home: mergeHomeTwo(a.home, b.home), retired };
  }, first);
}

function readRetired(value: JsonValue | undefined): Record<string, Removal> {
  const retired: Record<string, Removal> = {};
  if (value === undefined || !isObject(value)) return retired;
  for (const instanceId of Object.keys(value)) {
    const removal = readRemoval(value[instanceId]);
    if (removal !== undefined && removal !== null) retired[instanceId] = removal;
  }
  return retired;
}
