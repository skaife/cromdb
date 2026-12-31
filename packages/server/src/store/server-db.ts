// The server database: a CromDB database (server.cromdb) that holds the
// server's identity, settings, secrets and the registry of the databases it
// serves. Reached only through the driver, as "cromdb-server", and never
// synced with anything.
//
// One document per kind ("identity", "settings", "secrets"), and one per
// registered database. The identity document is written last by setup, so a
// server database without one is a setup that didn't finish.

import { DriverError, type DocumentData, type Driver, type JsonObject, type JsonValue } from "@cromdb/driver";
import { SERVER_PRINCIPAL } from "../directory/directory.js";
import { readSettings, settingsContent, type SecretKey, type Settings } from "../settings.js";
import { isIsoTime } from "../text.js";
import { openServerFile, serverFile } from "./open.js";

/** The layout of the server database's documents. A newer one is refused. */
export const SERVER_DB_FORMAT = 1;
const SERVER_ONLY = [SERVER_PRINCIPAL.id];

export interface Identity {
  /** This server, unique to it. */
  readonly serverId: string;
  /** The deployment the server belongs to; servers that join it share it. */
  readonly deploymentId: string;
  readonly createdAt: string;
  /** The directory's CromDB databaseId. */
  readonly directoryDatabaseId: string;
}

export interface DatabaseRecord {
  readonly databaseId: string;
  readonly name: string;
  /** The file name under the data directory's databases folder. */
  readonly file: string;
  readonly createdAt: string;
  readonly createdBy: string;
  /** The serverId of the database's home server. */
  readonly home: string;
}

/** A refusal to show at the console: setup missing or unfinished, a damaged or newer server database. */
export class ServerDbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerDbError";
  }
}

export { serverFile };

/** What a second opener of a data directory is told. */
export const IN_USE = "The server is running, or another command is using this data directory. Stop it first.";

/** Refuses a driver that can't lock database files: the server relies on the lock. */
async function requireLocking(driver: Driver): Promise<void> {
  const info = await driver.call("driver.info", {});
  if (!(info.storageOptions.sqlite ?? []).includes("exclusive")) {
    throw new ServerDbError(`The driver ${info.driver.name} ${info.driver.version} can't lock database files, which the server needs.`);
  }
}

/** Runs an open of the server database, telling a locked file apart. */
async function opening<T>(open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    if (error instanceof DriverError && error.code === "STORAGE_LOCKED") {
      throw new ServerDbError(IN_USE);
    }
    throw error;
  }
}

type Single = "identity" | "settings" | "secrets" | "maintenance" | "backup" | "join";

/**
 * Local records kept by key, never replicated: join requests this server
 * received (by requestId), the links this server runs (peerLink, by linkId,
 * with the token it sends) and the tokens it accepts (peerToken, by linkId,
 * the token's hash only). By databaseId: the identity a database's bookmark
 * was last kept for (bookmarked), and an old file found put back (oldFile).
 */
export type RecordKind = "joinRequest" | "peerLink" | "peerToken" | "outgoingTicket" | "syncSeen" | "copyWanted" | "bookmarked" | "oldFile";
const RECORD_KINDS: readonly RecordKind[] = ["joinRequest", "peerLink", "peerToken", "outgoingTicket", "syncSeen", "copyWanted", "bookmarked", "oldFile"];
const RECORD_KEY: Readonly<Record<RecordKind, string>> = {
  joinRequest: "requestId",
  peerLink: "linkId",
  peerToken: "linkId",
  outgoingTicket: "ticketId",
  syncSeen: "databaseId",
  copyWanted: "databaseId",
  bookmarked: "databaseId",
  oldFile: "databaseId",
};

type Kind = Single | RecordKind | "database";

/** The secret that isn't a setting: the server's private key, made by setup or at the first start that lacks one. */
const SERVER_KEY = "serverPrivateKey";

interface Stored {
  readonly id: string;
  version: string;
  content: JsonObject;
}

function get(object: JsonObject, key: string): JsonValue | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function readIdentity(content: JsonObject): Identity | undefined {
  const values = {
    serverId: get(content, "serverId"),
    deploymentId: get(content, "deploymentId"),
    createdAt: get(content, "createdAt"),
    directoryDatabaseId: get(content, "directoryDatabaseId"),
  };
  return typeof values.serverId === "string" &&
    typeof values.deploymentId === "string" &&
    isIsoTime(values.createdAt) &&
    typeof values.directoryDatabaseId === "string"
    ? (values as Identity)
    : undefined;
}

function readDatabase(content: JsonObject): DatabaseRecord | undefined {
  const keys = ["databaseId", "name", "file", "createdBy", "home"] as const;
  const createdAt = get(content, "createdAt");
  if (!keys.every((key) => typeof get(content, key) === "string") || !isIsoTime(createdAt)) {
    return undefined;
  }
  return Object.fromEntries([...keys.map((key) => [key, get(content, key)]), ["createdAt", createdAt]]) as unknown as DatabaseRecord;
}

/** What the last maintenance run did to one database. */
export interface MaintenanceEntry {
  /** "the server database", "the directory", or database "<name>". */
  readonly what: string;
  /** When its step ended. */
  readonly at: string;
  readonly ok: boolean;
  readonly tombstones?: number;
  readonly entries?: number;
  readonly horizon?: number;
  /** Change entries purge removed since the database was last compacted. */
  readonly sinceCompact: number;
  readonly compactedAt?: string;
  /** The file's size and its free space after the step, when the driver can measure them. */
  readonly totalBytes?: number;
  readonly freeBytes?: number;
  readonly error?: string;
  /** Why the step left the database alone: a replica that takes no changes. */
  readonly skipped?: string;
}

/** The last maintenance run, kept for the status page. */
export interface MaintenanceRecord {
  readonly lastRunAt: string;
  /** By databaseId. */
  readonly databases: Readonly<Record<string, MaintenanceEntry>>;
}

/** The last backup run, kept for the Backups and Status pages. */
export interface BackupRecord {
  /** When it ended. */
  readonly at: string;
  readonly ok: boolean;
  /** What started it: the daily maintenance, Back up now, or the backup command. */
  readonly trigger: "scheduled" | "manual" | "command";
  /** The set's folder name, when it finished. */
  readonly name?: string;
  /** The set's size in bytes, when it finished. */
  readonly bytes?: number;
  /** How many databases were skipped, when it finished. */
  readonly skipped?: number;
  /** Why it failed. */
  readonly error?: string;
}

function readBackupRecord(content: JsonObject): BackupRecord | undefined {
  const at = get(content, "at");
  const ok = get(content, "ok");
  const trigger = get(content, "trigger");
  if (!isIsoTime(at) || typeof ok !== "boolean" || (trigger !== "scheduled" && trigger !== "manual" && trigger !== "command")) {
    return undefined;
  }
  const name = get(content, "name");
  const bytes = get(content, "bytes");
  const skipped = get(content, "skipped");
  const error = get(content, "error");
  return {
    at,
    ok,
    trigger,
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof bytes === "number" ? { bytes } : {}),
    ...(typeof skipped === "number" ? { skipped } : {}),
    ...(typeof error === "string" ? { error } : {}),
  };
}

function readMaintenance(content: JsonObject): MaintenanceRecord | undefined {
  const lastRunAt = get(content, "lastRunAt");
  const databases = get(content, "databases");
  if (!isIsoTime(lastRunAt) || typeof databases !== "object" || databases === null || Array.isArray(databases)) {
    return undefined;
  }
  const entries: Record<string, MaintenanceEntry> = {};
  for (const id of Object.keys(databases)) {
    const entry = get(databases, id);
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return undefined;
    }
    const value = (key: string) => get(entry, key);
    if (typeof value("what") !== "string" || !isIsoTime(value("at")) || typeof value("ok") !== "boolean" || typeof value("sinceCompact") !== "number") {
      return undefined;
    }
    entries[id] = entry as unknown as MaintenanceEntry;
  }
  return { lastRunAt, databases: entries };
}

export class ServerDb {
  readonly #driver: Driver;
  readonly handle: string;
  /** The server database's own CromDB databaseId. */
  readonly databaseId: string;
  readonly #single = new Map<Single, Stored>();
  readonly #records = new Map<RecordKind, Map<string, Stored>>(RECORD_KINDS.map((kind) => [kind, new Map()]));
  readonly #databases = new Map<string, { readonly stored: Stored; record: DatabaseRecord }>();
  #settings: Settings | undefined;

  private constructor(driver: Driver, handle: string, databaseId: string) {
    this.#driver = driver;
    this.handle = handle;
    this.databaseId = databaseId;
  }

  get #on() {
    return { handle: this.handle, principal: SERVER_PRINCIPAL };
  }

  /**
   * Makes a new server database at path, with its settings and secrets. The
   * identity is written by writeIdentity once everything else exists.
   */
  static async create(driver: Driver, path: string, settings: Settings, secrets: Readonly<Record<SecretKey, string>>): Promise<ServerDb> {
    await requireLocking(driver);
    const { handle, databaseId } = await opening(() => driver.call("database.create", { storage: serverFile(path), principal: SERVER_PRINCIPAL }));
    const db = new ServerDb(driver, handle, databaseId);
    await db.#create("settings", settingsContent(settings));
    await db.#create("secrets", { values: { ...secrets } });
    db.#settings = settings;
    await db.applyPurgeSetting();
    return db;
  }

  /**
   * Opens the server database at path and reads it. One an earlier server
   * made at a lower level is raised first (see openServerFile), logged.
   */
  static async open(driver: Driver, path: string, log: (message: string) => void = () => {}, options: { readonly raise?: boolean } = {}): Promise<ServerDb> {
    await requireLocking(driver);
    let handle: string;
    let databaseId: string;
    try {
      ({ handle, databaseId } = await opening(() => openServerFile(driver, path, "the server database", log, options)));
    } catch (error) {
      if (error instanceof DriverError && error.code === "NO_DATABASE") {
        throw new ServerDbError(`There is no server database at ${path}. Run "cromdb-server setup" first.`);
      }
      throw error;
    }
    const db = new ServerDb(driver, handle, databaseId);
    try {
      await db.#load();
    } catch (error) {
      await driver.call("database.close", { handle });
      throw error;
    }
    return db;
  }

  async #load(): Promise<void> {
    let after: string | undefined;
    const documents: DocumentData[] = [];
    do {
      const page = await this.#driver.call("documents.find", { ...this.#on, limit: 1000, ...(after === undefined ? {} : { after }) });
      documents.push(...page.documents);
      after = page.next ?? undefined;
    } while (after !== undefined);
    for (const document of documents) {
      const kind = get(document.content, "type");
      const stored: Stored = { id: document.id, version: document.version, content: document.content };
      if (kind === "database") {
        const record = readDatabase(document.content);
        if (record === undefined || this.#databases.has(record.databaseId)) {
          throw new ServerDbError(`The server database is damaged: database record ${document.id} is unreadable or repeated`);
        }
        this.#databases.set(record.databaseId, { stored, record });
      } else if (typeof kind === "string" && (RECORD_KINDS as readonly string[]).includes(kind)) {
        const records = this.#records.get(kind as RecordKind) as Map<string, Stored>;
        const key = get(document.content, RECORD_KEY[kind as RecordKind]);
        if (typeof key !== "string" || records.has(key)) {
          throw new ServerDbError(`The server database is damaged: ${kind} record ${document.id} is unreadable or repeated`);
        }
        records.set(key, stored);
      } else if (kind === "identity" || kind === "settings" || kind === "secrets" || kind === "maintenance" || kind === "backup" || kind === "join") {
        if (this.#single.has(kind)) {
          throw new ServerDbError(`The server database is damaged: it has more than one ${kind} document`);
        }
        this.#single.set(kind, stored);
      }
    }
    const identity = this.#single.get("identity");
    if (identity === undefined && !this.#single.has("join")) {
      throw new ServerDbError("Setup didn't finish: the server database has no identity. Remove the data directory and run setup again.");
    }
    if (identity !== undefined) {
      const format = get(identity.content, "format");
      if (typeof format !== "number" || format > SERVER_DB_FORMAT) {
        throw new ServerDbError(`The server database has format ${JSON.stringify(format)}; this server reads format ${SERVER_DB_FORMAT}. Use a newer server.`);
      }
      if (readIdentity(identity.content) === undefined) {
        throw new ServerDbError("The server database is damaged: its identity is unreadable");
      }
    }
    const settings = readSettings(this.#require("settings").content);
    if (!settings.ok) {
      throw new ServerDbError(settings.problem);
    }
    this.#settings = settings.value;
    this.#require("secrets");
  }

  #require(kind: Single): Stored {
    const stored = this.#single.get(kind);
    if (stored === undefined) {
      throw new ServerDbError(`The server database is damaged: it has no ${kind} document`);
    }
    return stored;
  }

  async #create(kind: Kind, fields: JsonObject, fieldTypes: Record<string, "datetime"> = {}): Promise<Stored> {
    const content: JsonObject = { type: kind, ...fields };
    const { document } = await this.#driver.call("documents.create", {
      ...this.#on,
      content,
      fieldTypes,
      readers: SERVER_ONLY,
      writers: SERVER_ONLY,
    });
    const stored: Stored = { id: document.id, version: document.version, content: document.content };
    if (kind !== "database" && !(RECORD_KINDS as readonly string[]).includes(kind)) this.#single.set(kind as Single, stored);
    return stored;
  }

  async #save(stored: Stored, fields: JsonObject, fieldTypes: Record<string, "datetime"> = {}): Promise<void> {
    const content: JsonObject = { type: get(stored.content, "type") ?? null, ...fields };
    const { document } = await this.#driver.call("documents.save", {
      ...this.#on,
      id: stored.id,
      ifVersion: stored.version,
      content,
      fieldTypes,
      readers: SERVER_ONLY,
      writers: SERVER_ONLY,
    });
    stored.version = document.version;
    stored.content = document.content;
  }

  /** Writes the identity, which marks setup as finished. */
  async writeIdentity(identity: Identity): Promise<void> {
    if (this.#single.has("identity")) {
      throw new ServerDbError("The server database already has an identity");
    }
    await this.#create("identity", { format: SERVER_DB_FORMAT, ...identity }, { "/createdAt": "datetime" });
  }

  /** Whether the server is joining a deployment: set up with a join, and not yet approved. */
  get joining(): boolean {
    return !this.#single.has("identity") && this.#single.has("join");
  }

  /** The join in progress, as stored, or undefined once the server has its identity. */
  get join(): JsonObject | undefined {
    return this.joining ? this.#single.get("join")?.content : undefined;
  }

  /** Writes the join in progress (setup makes it; the joining server updates it). */
  async saveJoin(fields: JsonObject): Promise<void> {
    const stored = this.#single.get("join");
    if (stored === undefined) {
      await this.#create("join", fields);
    } else {
      await this.#save(stored, fields);
    }
  }

  /**
   * Finishes a join: writes the identity, which ends the joining state, then
   * removes the join document.
   */
  async finishJoin(identity: Identity): Promise<void> {
    await this.writeIdentity(identity);
    const stored = this.#single.get("join");
    if (stored !== undefined) {
      await this.#driver.call("documents.delete", { ...this.#on, id: stored.id, ifVersion: stored.version });
      this.#single.delete("join");
    }
  }

  get identity(): Identity {
    const identity = readIdentity(this.#require("identity").content);
    if (identity === undefined) {
      throw new ServerDbError("The server database has no readable identity");
    }
    return identity;
  }

  get settings(): Settings {
    if (this.#settings === undefined) {
      throw new ServerDbError("The server database has no settings");
    }
    return this.#settings;
  }

  /** The settings document's version: changes on every save. */
  get settingsVersion(): string {
    return this.#require("settings").version;
  }

  /**
   * Makes the engine's purgeAfterDays for this database match the
   * serverDbPurgeAfterDays setting. Returns the change, or undefined if
   * there was none.
   */
  async applyPurgeSetting(): Promise<{ readonly from: number; readonly to: number } | undefined> {
    const wanted = this.settings.serverDbPurgeAfterDays;
    const { settings } = await this.#driver.call("settings.get", this.#on);
    if (settings.purgeAfterDays === wanted) {
      return undefined;
    }
    await this.#driver.call("settings.save", { ...this.#on, settings: { purgeAfterDays: wanted } });
    return { from: settings.purgeAfterDays, to: wanted };
  }

  async saveSettings(settings: Settings): Promise<void> {
    await this.#save(this.#require("settings"), settingsContent(settings));
    this.#settings = settings;
  }

  /** The last maintenance run, or undefined before the first (or if its record is unreadable). */
  get maintenance(): MaintenanceRecord | undefined {
    const stored = this.#single.get("maintenance");
    return stored === undefined ? undefined : readMaintenance(stored.content);
  }

  async saveMaintenance(record: MaintenanceRecord): Promise<void> {
    const fields: JsonObject = { lastRunAt: record.lastRunAt, databases: JSON.parse(JSON.stringify(record.databases)) as JsonObject };
    const fieldTypes: Record<string, "datetime"> = { "/lastRunAt": "datetime" };
    for (const [id, entry] of Object.entries(record.databases)) {
      const at = `/databases/${id.replaceAll("~", "~0").replaceAll("/", "~1")}`;
      fieldTypes[`${at}/at`] = "datetime";
      if (entry.compactedAt !== undefined) fieldTypes[`${at}/compactedAt`] = "datetime";
    }
    const stored = this.#single.get("maintenance");
    if (stored === undefined) {
      await this.#create("maintenance", fields, fieldTypes);
    } else {
      await this.#save(stored, fields, fieldTypes);
    }
  }

  /** The last backup run, or undefined before the first (or if its record is unreadable). */
  get lastBackup(): BackupRecord | undefined {
    const stored = this.#single.get("backup");
    return stored === undefined ? undefined : readBackupRecord(stored.content);
  }

  async saveLastBackup(record: BackupRecord): Promise<void> {
    const fields = JSON.parse(JSON.stringify(record)) as JsonObject;
    const fieldTypes: Record<string, "datetime"> = { "/at": "datetime" };
    const stored = this.#single.get("backup");
    if (stored === undefined) {
      await this.#create("backup", fields, fieldTypes);
    } else {
      await this.#save(stored, fields, fieldTypes);
    }
  }

  /** A secret, or undefined if it isn't set. */
  secret(key: SecretKey): string | undefined {
    const values = get(this.#require("secrets").content, "values");
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      return undefined;
    }
    const value = get(values, key);
    return typeof value === "string" ? value : undefined;
  }

  /** The server's private key (PKCS #8 PEM), or undefined if it has none yet. */
  get serverKey(): string | undefined {
    const values = get(this.#require("secrets").content, "values");
    if (typeof values !== "object" || values === null || Array.isArray(values)) {
      return undefined;
    }
    const value = get(values, SERVER_KEY);
    return typeof value === "string" ? value : undefined;
  }

  async setServerKey(privateKey: string): Promise<void> {
    await this.#setSecretValue(SERVER_KEY, privateKey);
  }

  async setSecret(key: SecretKey, value: string): Promise<void> {
    await this.#setSecretValue(key, value);
  }

  async #setSecretValue(key: string, value: string): Promise<void> {
    const stored = this.#require("secrets");
    const values = get(stored.content, "values");
    const current = typeof values === "object" && values !== null && !Array.isArray(values) ? values : {};
    await this.#save(stored, { values: { ...current, [key]: value } });
  }

  /** The local records of a kind, as stored. */
  records(kind: RecordKind): JsonObject[] {
    return [...(this.#records.get(kind) as Map<string, Stored>).values()].map((stored) => stored.content);
  }

  record(kind: RecordKind, key: string): JsonObject | undefined {
    return (this.#records.get(kind) as Map<string, Stored>).get(key)?.content;
  }

  /** Writes a local record, made or replaced, keyed by its key field (requestId or linkId). */
  async putRecord(kind: RecordKind, fields: JsonObject, fieldTypes: Record<string, "datetime"> = {}): Promise<void> {
    const key = get(fields, RECORD_KEY[kind]);
    if (typeof key !== "string") {
      throw new ServerDbError(`A ${kind} record needs a ${RECORD_KEY[kind]}`);
    }
    const records = this.#records.get(kind) as Map<string, Stored>;
    const stored = records.get(key);
    if (stored === undefined) {
      records.set(key, await this.#create(kind, fields, fieldTypes));
    } else {
      await this.#save(stored, fields, fieldTypes);
    }
  }

  async deleteRecord(kind: RecordKind, key: string): Promise<void> {
    const records = this.#records.get(kind) as Map<string, Stored>;
    const stored = records.get(key);
    if (stored === undefined) return;
    await this.#driver.call("documents.delete", { ...this.#on, id: stored.id, ifVersion: stored.version });
    records.delete(key);
  }

  databases(): DatabaseRecord[] {
    return [...this.#databases.values()].map(({ record }) => record);
  }

  async addDatabase(record: DatabaseRecord): Promise<void> {
    if (this.#databases.has(record.databaseId)) {
      throw new ServerDbError(`Database ${record.databaseId} is already registered`);
    }
    const stored = await this.#create("database", { ...record }, { "/createdAt": "datetime" });
    this.#databases.set(record.databaseId, { stored, record });
  }

  /** Gives a registered database a new name, on this server only: the name is the registry's, not the database's. */
  async renameDatabase(databaseId: string, name: string): Promise<DatabaseRecord> {
    const entry = this.#databases.get(databaseId);
    if (entry === undefined) {
      throw new ServerDbError(`Database ${databaseId} is not registered`);
    }
    const record: DatabaseRecord = { ...entry.record, name };
    await this.#save(entry.stored, { ...record }, { "/createdAt": "datetime" });
    entry.record = record;
    return record;
  }

  /** Takes a database out of the registry. */
  async removeDatabase(databaseId: string): Promise<void> {
    const entry = this.#databases.get(databaseId);
    if (entry === undefined) return;
    await this.#driver.call("documents.delete", { ...this.#on, id: entry.stored.id, ifVersion: entry.stored.version });
    this.#databases.delete(databaseId);
  }

  async close(): Promise<void> {
    await this.#driver.call("database.close", { handle: this.handle });
  }
}
