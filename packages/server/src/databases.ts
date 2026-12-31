// The databases the server serves: the registry in the server database, and
// their open handles.
//
// Before a file is opened at a start, it is held against its bookmark
// (bookmarks.ts). An old file someone put back goes on under a new identity,
// so what is saved in it can't be mistaken for what it once held: nothing is
// refused, and nothing is lost. Other servers that hold the database don't
// take its changes until it joins them again with a ticket from one of them
// (takeTicket); the server's pages say so.

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { DriverError, type Driver, type JsonObject } from "@cromdb/driver";
import { adopt, checkSet, copyInto, RestoreError } from "./backups/restore.js";
import type { Bookmarks, Verdict } from "./bookmarks.js";
import { restrict, type DataPaths } from "./data-dir.js";
import { SERVER_PRINCIPAL } from "./directory/directory.js";
import { keepOldFile, oldFile, type OldFile } from "./old-files.js";
import { openServerFile } from "./store/open.js";
import { serverFile, type DatabaseRecord, type ServerDb } from "./store/server-db.js";

export type DatabaseState =
  | { readonly record: DatabaseRecord; readonly status: "open"; readonly handle: string }
  | { readonly record: DatabaseRecord; readonly status: "unavailable"; readonly reason: string };

export type OpenDatabase = Extract<DatabaseState, { status: "open" }>;

/** How long a database file replaced by a restore is kept, in its databases/replaced folder. */
export const REPLACED_KEEP_DAYS = 30;
const REPLACED_NAME = /^(.+\.cromdb)\.(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)$/;

/** What the engine refuses a join with, having written nothing: then an empty replica takes the file's place. */
const CANT_JOIN: ReadonlySet<string> = new Set(["STALE_REPLICA", "REWIND_DETECTED", "NOT_SUPPORTED", "SYNC_MISMATCH", "ACCESS_DENIED"]);

/** A ticket for a database this server holds, from another server that holds it. */
export interface TakeTicket {
  readonly ticket: JsonObject;
  /** The hello of the server that gave it, taken with it; servers up to 0.7.1 send none. */
  readonly peer?: JsonObject | undefined;
  readonly databaseId: string;
  /** Who gave it and who asked for it, for the log. */
  readonly from: string;
  readonly by: string;
  readonly now: Date;
  /** Don't join with what the file holds: an empty replica, the file kept for Recover. */
  readonly empty?: boolean;
}

export interface TicketTaken {
  readonly state: OpenDatabase;
  /** null: the file joined the others with all it holds. Else it was replaced, and is kept there, relative to the data directory. */
  readonly replaced: string | null;
}

/** What restoring one database did. */
export interface DatabaseRestore {
  readonly state: OpenDatabase;
  /** Where the file it replaced was kept, relative to the data directory, if there was one. */
  readonly replaced: string | undefined;
  /** The restored replica's new instance ID. */
  readonly instanceId: string;
  /** The instance ID retired in it: the replica it was a backup of. */
  readonly retired: string;
  /** Whether the database wasn't in the registry, and was added to it. */
  readonly registered: boolean;
}

export interface DatabasesOptions {
  readonly driver: Driver;
  readonly paths: DataPaths;
  /** Where the registry is kept. */
  readonly serverDb: ServerDb;
  readonly log: (message: string) => void;
  /** false: a database file an older server made is left unavailable, not raised (see openServerFile). */
  readonly raise?: boolean;
  /** Where the files' bookmarks are kept. Without them no file is checked (the backup command, which changes nothing). */
  readonly bookmarks?: Bookmarks;
  /** The time a file found put back is recorded with; the clock by default. */
  readonly now?: () => Date;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function removeFile(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
}

export class Databases {
  readonly #driver: Driver;
  readonly #paths: DataPaths;
  readonly #serverDb: ServerDb;
  readonly #log: (message: string) => void;
  readonly #raise: boolean;
  readonly #bookmarks: Bookmarks | undefined;
  readonly #now: () => Date;
  /** The databases whose bookmark is gone, so nothing here can tell whether the file is the latest: until settled. */
  readonly #unsure = new Set<string>();
  /** Those of them taken as they are since this start, with nobody to ask. */
  readonly #unchecked = new Set<string>();
  readonly #byId = new Map<string, DatabaseState>();
  /** The databases a restore holds now: from the start of its turn to its end. */
  readonly #restoring = new Set<string>();
  /** Settles when the last create or backup run queued has ended. */
  #turns: Promise<unknown> = Promise.resolve();

  private constructor(options: DatabasesOptions) {
    this.#driver = options.driver;
    this.#paths = options.paths;
    this.#serverDb = options.serverDb;
    this.#log = options.log;
    this.#raise = options.raise ?? true;
    this.#bookmarks = options.bookmarks;
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Opens every registered database, raising one an earlier server made at a
   * lower level (see openServerFile). One that fails (a missing file, a level
   * the driver neither serves nor raises, another database in the file) is logged and
   * marked unavailable; the others are served. Files in the databases folder
   * that no record names are logged, never opened, served or removed.
   * The directory is never in the registry, so it can't be served.
   */
  static async open(options: DatabasesOptions): Promise<Databases> {
    const databases = new Databases(options);
    const records = options.serverDb.databases();
    const { directoryDatabaseId } = options.serverDb.identity;
    for (const record of records) {
      databases.#byId.set(record.databaseId, await databases.#openOne(record, directoryDatabaseId));
    }
    const known = new Set(records.map((record) => record.file));
    let files: string[] = [];
    try {
      files = readdirSync(options.paths.databases);
    } catch (error) {
      options.log(`Can't list ${options.paths.databases}: ${(error as Error).message}`);
    }
    for (const file of files) {
      if (file.endsWith(".cromdb") && !known.has(file)) {
        options.log(`${join(options.paths.databases, file)} is not registered; it is not served`);
      }
    }
    return databases;
  }

  async #openOne(record: DatabaseRecord, directoryDatabaseId: string): Promise<DatabaseState> {
    const unavailable = (reason: string): DatabaseState => {
      this.#log(`Database ${record.databaseId} (${JSON.stringify(record.name)}) is unavailable: ${reason}`);
      return { record, status: "unavailable", reason };
    };
    if (record.databaseId === directoryDatabaseId) {
      return unavailable("it is the directory, which is never served");
    }
    if (record.file.includes("/") || record.file.includes("\\") || !record.file.endsWith(".cromdb")) {
      return unavailable(`its file name ${JSON.stringify(record.file)} is not a .cromdb file in the databases folder`);
    }
    const path = join(this.#paths.databases, record.file);
    const what = `database ${JSON.stringify(record.name)}`;
    const verdict = await this.#check(record, path);
    let opened: { handle: string; databaseId: string };
    try {
      opened = verdict.kind === "old" ? await this.#goOnWithOld(record, path, what, verdict) : await openServerFile(this.#driver, path, what, this.#log, { raise: this.#raise });
    } catch (error) {
      return unavailable(verdict.kind === "old" ? `an old file of it was put back, and it can't go on with that file: ${errorText(error)}` : errorText(error));
    }
    if (opened.databaseId !== record.databaseId) {
      await this.#driver.call("database.close", { handle: opened.handle });
      return unavailable(`its file holds database ${opened.databaseId}`);
    }
    if (verdict.kind === "unsure") this.#unsure.add(record.databaseId);
    else await this.#settle(record.databaseId, opened.handle);
    return { record, status: "open", handle: opened.handle };
  }

  /** Holds a database's file against its bookmarks, after finishing a replacement a stop interrupted. */
  async #check(record: DatabaseRecord, path: string): Promise<Verdict> {
    if (this.#bookmarks === undefined) return { kind: "good" };
    const { databaseId } = record;
    const unfinished = await this.#bookmarks.unfinished(databaseId);
    if (unfinished?.aside != null) await this.#finishReplacing(record, path, unfinished.aside);
    try {
      return await this.#bookmarks.check(databaseId, path);
    } catch {
      // Opening it says what is wrong with it.
      return { kind: "good" };
    }
  }

  /**
   * After a stop while a database's file was being replaced: if the new file
   * isn't there or isn't finished, the one that was moved aside goes back.
   */
  async #finishReplacing(record: DatabaseRecord, path: string, aside: string): Promise<void> {
    const kept = join(this.#paths.databases, "replaced", basename(aside));
    if (!existsSync(kept)) return;
    let finished = false;
    if (existsSync(path)) {
      try {
        const { handle, instanceId } = await this.#driver.call("database.open", { storage: serverFile(path) });
        finished = (await this.#driver.call("sync.state", { handle, principal: SERVER_PRINCIPAL })).backupOf === undefined;
        await this.#driver.call("database.close", { handle });
        const notice = this.oldFile(record.databaseId);
        if (finished && notice !== undefined) await keepOldFile(this.#serverDb, { ...notice, instanceId, newReplicaAt: this.#now().toISOString(), replaced: basename(aside), joinedAt: null });
      } catch {
        finished = false;
      }
    }
    if (finished) return;
    removeFile(path);
    renameSync(kept, path);
    this.#log(`Database ${record.databaseId} (${JSON.stringify(record.name)}): replacing its file didn't finish before the server stopped; the file it had is back in place`);
  }

  /**
   * Opens an old file someone put back as a new replica. What was found is
   * written down first, so a stop anywhere in between loses no notice of it:
   * the next start finds the file old again, or already going on.
   */
  async #goOnWithOld(record: DatabaseRecord, path: string, what: string, old: Extract<Verdict, { kind: "old" }>): Promise<{ handle: string; databaseId: string }> {
    const bookmarks = this.#bookmarks as Bookmarks;
    const { databaseId } = record;
    const pending = oldFile(this.#serverDb, databaseId);
    const notice: OldFile =
      pending !== undefined && pending.instanceId === null && pending.was === old.instanceId
        ? pending
        : { databaseId, was: old.instanceId, instanceId: null, noticedAt: this.#now().toISOString(), found: old.by, fileChangeAt: old.fileChangeAt, lastKnownAt: old.lastKnownAt, newReplicaAt: null, replaced: null, joinedAt: null };
    await keepOldFile(this.#serverDb, notice);
    let { bookmark } = old;
    const { levels } = await this.#driver.call("driver.info", {});
    if (old.level < levels.min) {
      // Raising it writes to it, which could take it past the bookmark: from
      // here on it counts as old wherever its change log is.
      bookmark = await bookmarks.asOld(databaseId, old.instanceId, notice.lastKnownAt);
      const raised = await openServerFile(this.#driver, path, what, this.#log);
      await this.#driver.call("database.close", { handle: raised.handle });
    }
    const adopted = await this.#driver.call("database.adopt", { storage: serverFile(path), principal: SERVER_PRINCIPAL, bookmark });
    this.#log(
      `Database ${databaseId} (${JSON.stringify(record.name)}): an old file of it was put back (${old.why}). Its last change is from ${notice.fileChangeAt ?? "before its first"}, and this server knew of changes up to ${notice.lastKnownAt}. It goes on with that file as instance ${adopted.instanceId}; ${old.instanceId} is retired in it`,
    );
    return adopted;
  }

  /** The file open under handle is the database's: its bookmark starts there, and a notice about another file ends. */
  async #settle(databaseId: string, handle: string): Promise<void> {
    if (this.#bookmarks === undefined) return;
    this.#unsure.delete(databaseId);
    const notice = oldFile(this.#serverDb, databaseId);
    if (notice !== undefined) {
      const { instanceId } = await this.#driver.call("database.info", { handle });
      if (notice.instanceId === null && instanceId !== notice.was) await keepOldFile(this.#serverDb, { ...notice, instanceId });
      else if (notice.instanceId !== instanceId) await this.#serverDb.deleteRecord("oldFile", databaseId);
    }
    await this.#bookmarks.inPlace(databaseId, handle);
  }

  /** The databases nothing here can tell are the latest: their changes wait for another server that holds them, if there is one. */
  get unsure(): ReadonlySet<string> {
    return this.#unsure;
  }

  /** Those taken as they are since this start, as no other server holds them. */
  get unchecked(): ReadonlySet<string> {
    return this.#unchecked;
  }

  /** Takes a database whose bookmark was gone as it is: another server agrees with it, an admin says so, or (alone) there is nobody to ask. */
  async takeAsIs(databaseId: string, alone = false): Promise<void> {
    if (!this.#unsure.delete(databaseId)) return;
    const state = this.#byId.get(databaseId);
    if (state?.status !== "open") return;
    if (alone) {
      this.#unchecked.add(databaseId);
      this.#log(`Database ${databaseId} (${JSON.stringify(state.record.name)}): its bookmark is missing or damaged, so this server can't tell whether its file is the latest. No other server holds it, so it goes on with the file as it is`);
    }
    await this.#settle(databaseId, state.handle);
  }

  /** The handle to take a database's bookmark from: none while its file is being replaced or in doubt. */
  bookmarkHandle(databaseId: string): string | undefined {
    const state = this.#byId.get(databaseId);
    return state?.status === "open" && !this.#restoring.has(databaseId) && !this.#unsure.has(databaseId) ? state.handle : undefined;
  }

  /** What is known of an old file put back for this database, until it is dealt with. */
  oldFile(databaseId: string): OldFile | undefined {
    const notice = oldFile(this.#serverDb, databaseId);
    return notice?.instanceId === null ? undefined : notice;
  }

  /** Ends the notice of an old file: it was recovered from, or a server admin says there is nothing left to do. */
  async oldFileDone(databaseId: string, by: string, how: string): Promise<void> {
    if (oldFile(this.#serverDb, databaseId) === undefined) return;
    await this.#serverDb.deleteRecord("oldFile", databaseId);
    this.#log(`Database ${databaseId}: the old file put back is dealt with (${how}, by ${by})`);
  }

  /**
   * Makes a new database, registers it and opens it. The person making it is
   * its first admin, creator, writer and reader; "cromdb-server" is an admin
   * too, for sync. The file is named by a new random ID, not the database's
   * ID, which isn't known until the database exists; the registry says which
   * file holds which database. If anything fails, the file is closed and
   * removed and nothing is registered. A crash between the steps can leave a
   * file no record names, which the next start logs and never serves.
   * It waits while a backup runs (see whileUnchanged).
   */
  create(options: { name: string; personId: string; now: Date }): Promise<OpenDatabase> {
    return this.#inTurn(() => this.#create(options));
  }

  /**
   * Runs work while no database is created: creates asked for meanwhile
   * wait for it, and it waits for those already under way. A backup run
   * uses it, so the registry it backs up names exactly the files it backs
   * up.
   */
  whileUnchanged<T>(work: () => Promise<T>): Promise<T> {
    return this.#inTurn(work);
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turns.then(work, work);
    this.#turns = run.catch(() => undefined);
    return run;
  }

  async #create(options: { name: string; personId: string; now: Date }): Promise<OpenDatabase> {
    const { personId } = options;
    const principal = { id: personId };
    const file = `${randomUUID()}.cromdb`;
    const path = join(this.#paths.databases, file);
    const opened = await this.#driver.call("database.create", { storage: serverFile(path), principal });
    try {
      const { acl } = await this.#driver.call("acl.get", { handle: opened.handle, principal });
      await this.#driver.call("acl.save", {
        handle: opened.handle,
        principal,
        ifVersion: acl.version,
        admins: [personId, SERVER_PRINCIPAL.id],
        creators: [personId],
        writers: [personId],
        readers: [personId],
        noAccess: [],
      });
      const record: DatabaseRecord = {
        databaseId: opened.databaseId,
        name: options.name,
        file,
        createdAt: options.now.toISOString(),
        createdBy: personId,
        home: this.#serverDb.identity.serverId,
      };
      await this.#serverDb.addDatabase(record);
      const state: OpenDatabase = { record, status: "open", handle: opened.handle };
      this.#byId.set(record.databaseId, state);
      await this.#settle(record.databaseId, opened.handle);
      this.#log(`Database ${record.databaseId} (${JSON.stringify(record.name)}) created by ${personId} in ${file}`);
      return state;
    } catch (error) {
      try {
        await this.#driver.call("database.close", { handle: opened.handle });
        for (const suffix of ["", "-wal", "-shm", "-journal"]) {
          rmSync(path + suffix, { force: true });
        }
      } catch (cleanup) {
        this.#log(`Removing ${path} after a failed create failed: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`);
      }
      throw error;
    }
  }

  /** Renames an open database in the registry, on this server only. */
  async rename(databaseId: string, name: string): Promise<OpenDatabase> {
    const state = this.#byId.get(databaseId);
    if (state === undefined || state.status !== "open") {
      throw new Error(`Database ${databaseId} is not open`);
    }
    const record = await this.#serverDb.renameDatabase(databaseId, name);
    const renamed: OpenDatabase = { ...state, record };
    this.#byId.set(databaseId, renamed);
    this.#log(`Database ${databaseId} renamed from ${JSON.stringify(state.record.name)} to ${JSON.stringify(name)}`);
    return renamed;
  }

  /**
   * Puts one database back from a backup set, on the running server: the
   * set's backup of it is checked against the manifest, the live file is
   * closed and kept aside in databases/replaced (for REPLACED_KEEP_DAYS),
   * and the backup is adopted in its place, with a new instance ID, and
   * opened. A database the registry no longer names is registered again,
   * under its name in the set. If anything fails, the live file is put
   * back as it was. Waits while a backup or a create runs.
   */
  restore(options: { readonly from: string; readonly databaseId: string; readonly by: string; readonly now: Date }): Promise<DatabaseRestore> {
    return this.#inTurn(async () => {
      this.#restoring.add(options.databaseId);
      try {
        return await this.#restore(options);
      } finally {
        this.#restoring.delete(options.databaseId);
      }
    });
  }

  async #restore(options: { readonly from: string; readonly databaseId: string; readonly by: string; readonly now: Date }): Promise<DatabaseRestore> {
    const { databaseId } = options;
    const isIt = (file: { role: string; databaseId: string }) => file.role === "database" && file.databaseId === databaseId;
    const manifest = await checkSet(options.from, isIt);
    const file = manifest.files.find(isIt);
    if (file === undefined) {
      throw new RestoreError(`The set ${manifest.name} doesn't hold database ${databaseId}`);
    }
    const before = this.#byId.get(databaseId);
    const setFile = file.file ?? file.path.slice("databases/".length);
    const fileName = before?.record.file ?? (existsSync(join(this.#paths.databases, setFile)) ? `${randomUUID()}.cromdb` : setFile);
    const live = join(this.#paths.databases, fileName);
    const folder = join(this.#paths.databases, "replaced");
    const replaced = existsSync(live) ? join(folder, `${fileName}.${options.now.toISOString().slice(0, 19).replaceAll(":", "-")}Z`) : undefined;
    await this.#bookmarks?.replacing(databaseId, before?.status === "open" ? before.handle : undefined, replaced === undefined ? null : basename(replaced));
    if (before?.status === "open") {
      await this.#driver.call("database.close", { handle: before.handle });
    }
    if (replaced !== undefined) {
      mkdirSync(folder, { recursive: true });
      renameSync(live, replaced);
    }
    let adopted: { handle: string; instanceId: string } | undefined;
    try {
      copyInto(options.from, file, live);
      adopted = await adopt(this.#driver, live, file);
      let record = before?.record;
      if (record === undefined) {
        record = {
          databaseId,
          name: file.name ?? databaseId,
          file: fileName,
          createdAt: options.now.toISOString(),
          createdBy: options.by,
          home: this.#serverDb.identity.serverId,
        };
        await this.#serverDb.addDatabase(record);
      }
      const state: OpenDatabase = { record, status: "open", handle: adopted.handle };
      this.#byId.set(databaseId, state);
      await this.#settle(databaseId, adopted.handle);
      const kept = replaced === undefined ? undefined : `databases/replaced/${replaced.slice(join(this.#paths.databases, "replaced").length + 1)}`;
      this.#log(
        `Database ${databaseId} (${JSON.stringify(record.name)}) restored by ${options.by} from the backup ${manifest.name}: instance ${adopted.instanceId}, ${file.instanceId} retired${kept === undefined ? "" : `; the file it replaced is kept as ${kept}`}`,
      );
      return { state, replaced: kept, instanceId: adopted.instanceId, retired: file.instanceId, registered: before === undefined };
    } catch (error) {
      if (adopted !== undefined) {
        await this.#driver.call("database.close", { handle: adopted.handle }).catch(() => undefined);
      }
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        rmSync(live + suffix, { force: true });
      }
      if (replaced !== undefined) {
        renameSync(replaced, live);
      }
      if (before !== undefined) {
        this.#byId.set(databaseId, await this.#openOne(before.record, this.#serverDb.identity.directoryDatabaseId));
      } else {
        await this.#bookmarks?.forget(databaseId, undefined).catch(() => undefined);
      }
      throw error;
    }
  }

  /**
   * Whether a request on the database, given the handle it used, met a
   * restore: one holds the database now, or put a new replica in place since
   * the request found it.
   */
  restoring(databaseId: string, handle?: string): boolean {
    if (this.#restoring.has(databaseId)) return true;
    const state = this.#byId.get(databaseId);
    return handle !== undefined && state?.status === "open" && state.handle !== handle;
  }

  /** The files restores replaced for this database, kept in databases/replaced, oldest first. */
  replacedFiles(databaseId: string): { name: string; keptAt: string; bytes: number }[] {
    const file = this.#byId.get(databaseId)?.record.file;
    if (file === undefined) return [];
    const folder = join(this.#paths.databases, "replaced");
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return [];
    }
    const files = [];
    for (const name of names.sort()) {
      const match = REPLACED_NAME.exec(name);
      const stamp = match?.[2];
      if (match?.[1] !== file || stamp === undefined) continue;
      const keptAt = `${stamp.slice(0, 13)}:${stamp.slice(14, 16)}:${stamp.slice(17, 19)}.000Z`;
      files.push({ name, keptAt, bytes: statSync(join(folder, name)).size });
    }
    return files;
  }

  /** The path of a file a restore replaced for this database, or undefined if it has no such file. */
  replacedPath(databaseId: string, name: string): string | undefined {
    return this.replacedFiles(databaseId).some((file) => file.name === name) ? join(this.#paths.databases, "replaced", name) : undefined;
  }

  /**
   * Runs work on a copy of the file at source, made in the data directory's
   * recovering folder and removed afterwards, so the file itself is only
   * read: opening a file can write to it.
   */
  async withCopy<T>(source: string, work: (path: string) => Promise<T>): Promise<T> {
    const folder = join(this.#paths.root, "recovering");
    mkdirSync(folder, { recursive: true });
    restrict(folder, 0o700);
    const path = join(folder, `${randomUUID()}.cromdb`);
    try {
      copyFileSync(source, path);
      restrict(path, 0o600);
      return await work(path);
    } finally {
      for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        rmSync(path + suffix, { force: true });
      }
    }
  }

  /**
   * Makes a database whose file is a backup (someone put one in place by
   * hand) the live replica: it is adopted, with a new instance ID and the one
   * it was a backup of retired, and opened again. Only safe when no other
   * replica of the database is in use. Waits while a backup or a restore runs.
   */
  adoptInPlace(databaseId: string, by: string): Promise<{ state: OpenDatabase; instanceId: string; retired: string }> {
    return this.#inTurn(async () => {
      this.#restoring.add(databaseId);
      try {
        const before = this.#byId.get(databaseId);
        if (before === undefined || before.status !== "open") {
          throw new Error(`Database ${databaseId} is not open`);
        }
        const path = join(this.#paths.databases, before.record.file);
        await this.#bookmarks?.replacing(databaseId, before.handle, null);
        await this.#driver.call("database.close", { handle: before.handle });
        let adopted;
        try {
          adopted = await this.#driver.call("database.adopt", { storage: serverFile(path), principal: SERVER_PRINCIPAL });
        } catch (error) {
          this.#byId.set(databaseId, await this.#openOne(before.record, this.#serverDb.identity.directoryDatabaseId));
          throw error;
        }
        const state: OpenDatabase = { record: before.record, status: "open", handle: adopted.handle };
        this.#byId.set(databaseId, state);
        await this.#settle(databaseId, adopted.handle);
        this.#log(`Database ${databaseId} (${JSON.stringify(before.record.name)}) made the live replica by ${by}: its file was a backup of ${adopted.retired}, now retired; instance ${adopted.instanceId}`);
        return { state, instanceId: adopted.instanceId, retired: adopted.retired };
      } finally {
        this.#restoring.delete(databaseId);
      }
    });
  }

  /**
   * Makes this server's replica of a database another server holds, from a
   * ticket that server made for it, registers it and opens it. The name and
   * home come from the catalog. Refused for a database already here.
   */
  addFromTicket(options: { readonly ticket: JsonObject; readonly databaseId: string; readonly name: string; readonly createdAt: string; readonly createdBy: string; readonly home: string }): Promise<OpenDatabase> {
    return this.#inTurn(async () => {
      if (this.#byId.has(options.databaseId)) throw new Error(`Database ${options.databaseId} is on this server already`);
      const file = `${randomUUID()}.cromdb`;
      const path = join(this.#paths.databases, file);
      await this.#bookmarks?.replacing(options.databaseId, undefined, null);
      let opened: { handle: string; databaseId: string };
      try {
        opened = await this.#driver.call("database.createFromTicket", { storage: serverFile(path), principal: SERVER_PRINCIPAL, ticket: options.ticket });
      } catch (error) {
        await this.#bookmarks?.forget(options.databaseId, undefined).catch(() => undefined);
        throw error;
      }
      try {
        if (opened.databaseId !== options.databaseId) throw new Error(`The ticket is for database ${opened.databaseId}, not ${options.databaseId}`);
        const record: DatabaseRecord = { databaseId: opened.databaseId, name: options.name, file, createdAt: options.createdAt, createdBy: options.createdBy, home: options.home };
        await this.#serverDb.addDatabase(record);
        const state: OpenDatabase = { record, status: "open", handle: opened.handle };
        this.#byId.set(record.databaseId, state);
        await this.#settle(record.databaseId, opened.handle);
        this.#log(`Database ${record.databaseId} (${JSON.stringify(record.name)}) added to this server from a ticket, in ${file}`);
        return state;
      } catch (error) {
        await this.#driver.call("database.close", { handle: opened.handle }).catch(() => undefined);
        removeFile(path);
        await this.#bookmarks?.forget(options.databaseId, undefined).catch(() => undefined);
        throw error;
      }
    });
  }

  /**
   * This server's replica of a database joins the others with a ticket another
   * server gave: it takes the ticket's identity and keeps what it holds, so
   * its own changes go out with the next syncs as the others' come in. The
   * same file stays in place, and it happened or it didn't: the engine does
   * it in one step.
   *
   * A replica that can't join (it lacks what the others purged; it was written
   * to after it went back, before that was noticed; it is a backup) is
   * replaced: an empty replica from the same ticket takes its place, and the old
   * file is kept in databases/replaced for REPLACED_KEEP_DAYS, where Recover
   * finds it. If making that fails, the old file is put back and opened
   * again. empty asks for this at once.
   *
   * peer is the hello of the server that gave the ticket; servers up to 0.7.1
   * send none, and then only the first sync shows whether the file was too
   * old. The registry record stays as it is. Waits while a backup or a create
   * runs; requests meanwhile are DATABASE_RESTORING.
   */
  takeTicket(options: TakeTicket): Promise<TicketTaken> {
    return this.#inTurn(async () => {
      this.#restoring.add(options.databaseId);
      try {
        const joined = options.empty === true ? "asked for an empty one" : await this.#join(options);
        if (typeof joined !== "string") return joined;
        const { state, replaced } = await this.#replaceFromTicket(options, joined);
        return { state, replaced };
      } finally {
        this.#restoring.delete(options.databaseId);
      }
    });
  }

  /** The database's file joins the others as it is; or why it can't, with the file closed and as it was. */
  async #join({ ticket, peer, databaseId, from, by, now }: TakeTicket): Promise<TicketTaken | string> {
    const before = this.#byId.get(databaseId);
    if (before === undefined) throw new Error(`Database ${databaseId} isn't on this server`);
    if (before.status !== "open") return before.reason;
    const path = join(this.#paths.databases, before.record.file);
    await this.#bookmarks?.replacing(databaseId, before.handle, null);
    await this.#driver.call("database.close", { handle: before.handle });
    let opened: { handle: string; instanceId: string };
    try {
      opened = await this.#driver.call("database.join", { storage: serverFile(path), principal: SERVER_PRINCIPAL, ticket, ...(peer === undefined ? {} : { peer }) });
    } catch (error) {
      this.#byId.set(databaseId, await this.#openOne(before.record, this.#serverDb.identity.directoryDatabaseId));
      if (error instanceof DriverError && CANT_JOIN.has(error.code)) return error.message;
      throw error;
    }
    const state: OpenDatabase = { record: before.record, status: "open", handle: opened.handle };
    this.#byId.set(databaseId, state);
    const notice = this.oldFile(databaseId);
    if (notice !== undefined) {
      if (peer === undefined) await keepOldFile(this.#serverDb, { ...notice, instanceId: opened.instanceId, joinedAt: now.toISOString() });
      else await this.#serverDb.deleteRecord("oldFile", databaseId);
    }
    await this.#settle(databaseId, opened.handle);
    this.#log(`Database ${databaseId} (${JSON.stringify(before.record.name)}) joined the other servers' replicas with a ticket from ${from}, by ${by}: it keeps what it holds, as instance ${opened.instanceId}`);
    return { state, replaced: null };
  }

  /**
   * A sync brought in what another server holds. A file that joined without
   * its giver's hello wasn't too old, then, and there is nothing left to do
   * about it; an empty replica that took its place now knows the identity the
   * file had before it went back, and retires it.
   */
  async syncedIn(databaseId: string): Promise<void> {
    const notice = this.oldFile(databaseId);
    const state = this.#byId.get(databaseId);
    if (notice === undefined || state?.status !== "open") return;
    if (notice.joinedAt !== null) await this.#serverDb.deleteRecord("oldFile", databaseId);
    else if (notice.newReplicaAt !== null) await this.#retireWas(state.handle, notice.was);
  }

  /** An empty replica from the ticket in place of the file here, which is kept aside: why it didn't join is logged. */
  async #replaceFromTicket(options: TakeTicket, why: string): Promise<{ state: OpenDatabase; replaced: string }> {
    const { databaseId } = options;
    const before = this.#byId.get(databaseId);
    if (before === undefined) throw new Error(`Database ${databaseId} isn't on this server`);
    const { file } = before.record;
    const live = join(this.#paths.databases, file);
    const folder = join(this.#paths.databases, "replaced");
    const kept = join(folder, `${file}.${options.now.toISOString().slice(0, 19).replaceAll(":", "-")}Z`);
    await this.#bookmarks?.replacing(databaseId, before.status === "open" ? before.handle : undefined, basename(kept));
    if (before.status === "open") await this.#driver.call("database.close", { handle: before.handle });
    mkdirSync(folder, { recursive: true });
    if (existsSync(live)) renameSync(live, kept);
    for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(live + suffix, { force: true });
    const notice = this.oldFile(databaseId);
    let opened: { handle: string; databaseId: string } | undefined;
    try {
      opened = await this.#driver.call("database.createFromTicket", { storage: serverFile(live), principal: SERVER_PRINCIPAL, ticket: options.ticket });
      if (opened.databaseId !== databaseId) throw new Error(`The ticket is for database ${opened.databaseId}, not ${databaseId}`);
      const state: OpenDatabase = { record: before.record, status: "open", handle: opened.handle };
      this.#byId.set(databaseId, state);
      if (notice !== undefined) {
        // What is left of it: recovering from the file kept.
        const { instanceId } = await this.#driver.call("database.info", { handle: opened.handle });
        await keepOldFile(this.#serverDb, { ...notice, instanceId, newReplicaAt: options.now.toISOString(), replaced: basename(kept), joinedAt: null });
      }
      await this.#settle(databaseId, opened.handle);
      const replaced = `databases/replaced/${basename(kept)}`;
      this.#log(`Database ${databaseId} (${JSON.stringify(before.record.name)}) has a new replica from ${options.from}, by ${options.by}; the old file is kept as ${replaced}. It couldn't join the others: ${why}`);
      return { state, replaced };
    } catch (error) {
      if (opened !== undefined) await this.#driver.call("database.close", { handle: opened.handle }).catch(() => undefined);
      removeFile(live);
      if (existsSync(kept)) renameSync(kept, live);
      if (notice !== undefined) await keepOldFile(this.#serverDb, notice);
      this.#byId.set(databaseId, await this.#openOne(before.record, this.#serverDb.identity.directoryDatabaseId));
      throw error;
    }
  }

  /**
   * Retires the identity a replaced file had before it went back: this
   * server's own, which nothing has any more. (A file that joins does this
   * itself.) Left alone, the others would count on it for as long as
   * deletions are kept.
   */
  async #retireWas(handle: string, was: string): Promise<void> {
    try {
      await this.#driver.call("replicas.retire", { handle, principal: SERVER_PRINCIPAL, instanceId: was });
    } catch (error) {
      if (!(error instanceof DriverError && error.code === "NOT_FOUND")) this.#log(`Retiring the old identity ${was} failed: ${errorText(error)}`);
    }
  }

  /**
   * Takes a database off this server: closes it, moves its file to
   * databases/removed (kept REPLACED_KEEP_DAYS), and drops it from the
   * registry. For a replica another server retired.
   */
  drop(databaseId: string, now: Date): Promise<string | undefined> {
    return this.#inTurn(async () => {
      const state = this.#byId.get(databaseId);
      if (state === undefined) return undefined;
      const instanceId = state.status === "open" ? (await this.#driver.call("database.info", { handle: state.handle })).instanceId : undefined;
      if (state.status === "open") await this.#driver.call("database.close", { handle: state.handle });
      const folder = join(this.#paths.databases, "removed");
      mkdirSync(folder, { recursive: true });
      const kept = `${state.record.file}.${now.toISOString().slice(0, 19).replaceAll(":", "-")}Z`;
      const live = join(this.#paths.databases, state.record.file);
      if (existsSync(live)) renameSync(live, join(folder, kept));
      for (const suffix of ["-wal", "-shm", "-journal"]) rmSync(live + suffix, { force: true });
      await this.#serverDb.removeDatabase(databaseId);
      this.#unsure.delete(databaseId);
      await this.#bookmarks?.forget(databaseId, instanceId);
      await this.#serverDb.deleteRecord("oldFile", databaseId);
      this.#byId.delete(databaseId);
      return `databases/removed/${kept}`;
    });
  }

  /** Removes the files restores replaced, and the files of databases taken off this server, older than REPLACED_KEEP_DAYS. Returns their names. */
  pruneReplaced(now: Date): string[] {
    return [...this.#prune(now, "replaced", "a file a restore replaced"), ...this.#prune(now, "removed", "a database taken off this server")];
  }

  #prune(now: Date, where: "replaced" | "removed", what: string): string[] {
    const folder = join(this.#paths.databases, where);
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return [];
    }
    const removed: string[] = [];
    for (const name of names) {
      const match = REPLACED_NAME.exec(name);
      const stamp = match?.[2];
      if (stamp === undefined) continue;
      const at = Date.parse(`${stamp.slice(0, 13)}:${stamp.slice(14, 16)}:${stamp.slice(17, 19)}Z`);
      if (now.getTime() - at >= REPLACED_KEEP_DAYS * 86_400_000) {
        rmSync(join(folder, name), { force: true });
        removed.push(name);
        this.#log(`Removed databases/${where}/${name}: ${what}, kept ${REPLACED_KEEP_DAYS} days`);
      }
    }
    return removed;
  }

  /** The driver every database is reached through. */
  get driver(): Driver {
    return this.#driver;
  }

  list(): DatabaseState[] {
    return [...this.#byId.values()];
  }

  get(databaseId: string): DatabaseState | undefined {
    return this.#byId.get(databaseId);
  }
}
