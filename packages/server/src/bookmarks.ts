// Bookmarks: where each database's file was when the server last looked,
// kept outside the file. If someone puts an old file back, the next start
// sees that the file is behind its bookmark, before anything is written to
// it, and goes on with it under a new identity (databases.ts).
//
// Two are kept for each database. One in the data directory's bookmarks
// folder, which catches one file put back; one in the backups folder, which
// is usually another volume, and catches the whole data directory put back.
//
//   When: every few seconds while a database changes, before any of its
//   changes leave for another server, after maintenance, and at a clean stop.
//   In the backups folder once a minute, after maintenance and at a stop.
//
//   What a crash leaves: a bookmark names only what the file has committed,
//   so it can be behind the file but never ahead, and a good file always
//   passes. What a file from the seconds in between can lose, no other
//   server had.
//
//   Replaced on purpose (a restore, a new copy, a backup made live): the
//   bookmark says so first, so a stop halfway isn't taken for an old file.
//
// The backups folder can be shared, by a test machine restored from a set for
// one: its copies have other identities, and the files there are named by
// identity, so neither touches the other's.

import { constants } from "node:fs";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DriverError, type Driver, type JsonObject } from "@cromdb/driver";
import { SERVER_PRINCIPAL } from "./directory/directory.js";
import { serverFile } from "./store/open.js";
import type { ServerDb } from "./store/server-db.js";
import { readOnlyState } from "./states.js";
import { isIsoTime } from "./text.js";

/** How often the databases are looked at for changes. */
export const SAVE_MS = 5_000;
/** How often the copies in the backups folder are written, for the databases that changed. */
export const BACKUP_SAVE_MS = 60_000;
/** How long the backups folder may take: a network folder that hangs must not hold the server up. */
export const FOLDER_TIMEOUT_MS = 5_000;

const FORMAT = 1;

/** The engine's bookmark, as sync.bookmark gives it. */
interface Mark {
  readonly instanceId: string;
  readonly seq: number;
  readonly entry: string | null;
}

/** A bookmark as kept. */
interface Kept {
  readonly databaseId: string;
  /** null only while replacing, for a database that had none. */
  readonly mark: Mark | null;
  /** When it was taken. The database's last change was at most SAVE_MS before. */
  readonly savedAt: string;
  /** The file is being replaced on purpose: another identity in it is no old file. */
  readonly replacing: boolean;
  /** While replacing: where the live file is moved to meanwhile, in databases/replaced. */
  readonly aside: string | null;
}

type Read = { readonly kind: "none" } | { readonly kind: "damaged" } | { readonly kind: "kept"; readonly kept: Kept };

/** What a file is, held against its bookmarks. */
export type Verdict =
  /** As it was or further on, replaced on purpose, or never seen before. */
  | { readonly kind: "good" }
  /** Its bookmark is gone or damaged, and nothing else can tell whether the file is the latest. */
  | { readonly kind: "unsure" }
  | {
      readonly kind: "old";
      /** Which bookmark showed it: the one beside the data, or only the one in the backups folder. */
      readonly by: "data" | "backups";
      readonly bookmark: JsonObject;
      readonly instanceId: string;
      readonly level: number;
      readonly why: string;
      /** The file's last change, and the last this server knows of. */
      readonly fileChangeAt: string | null;
      readonly lastKnownAt: string;
      readonly fileSeq: number;
      readonly lastKnownSeq: number;
    };

export interface BookmarksOptions {
  readonly driver: Driver;
  readonly serverDb: ServerDb;
  /** The data directory's bookmarks folder. */
  readonly folder: string;
  /** The backups folder; undefined when backups are off. */
  readonly backupsFolder: string | undefined;
  /** The database's open handle; undefined while it has none to look at (unavailable, being replaced, or unsure). */
  readonly handle: (databaseId: string) => string | undefined;
  /** For tests. */
  readonly folderTimeoutMs?: number;
  readonly now: () => Date;
  readonly log: (message: string) => void;
}

function own(value: object, key: string): unknown {
  return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

function readMark(value: unknown): Mark | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const [instanceId, seq, entry] = [own(value, "instanceId"), own(value, "seq"), own(value, "entry")];
  return typeof instanceId === "string" && Number.isSafeInteger(seq) && (seq as number) >= 0 && (entry === null || typeof entry === "string") ? { instanceId, seq: seq as number, entry } : undefined;
}

function parseKept(text: string, databaseId: string): Kept | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || own(value, "format") !== FORMAT || own(value, "databaseId") !== databaseId) return undefined;
  const [savedAt, replacing, aside] = [own(value, "savedAt"), own(value, "replacing"), own(value, "aside")];
  const mark = own(value, "bookmark") === null ? null : readMark(own(value, "bookmark"));
  if (mark === undefined || !isIsoTime(savedAt) || typeof replacing !== "boolean" || !(aside === null || typeof aside === "string") || (mark === null && !replacing)) return undefined;
  return { databaseId, mark, savedAt: savedAt as string, replacing, aside };
}

/** Why a folder can't be used, for people. */
export function folderProblem(error: unknown): string {
  switch ((error as NodeJS.ErrnoException).code) {
    case "EROFS":
      return "it is read only";
    case "ENOSPC":
    case "EDQUOT":
      return "it is full";
    case "ENOENT":
    case "ENOTDIR":
      return "it isn't there";
    case "EACCES":
    case "EPERM":
      return "the server isn't allowed to write there";
    default:
      return error instanceof Error ? error.message : String(error);
  }
}

/** Writes a file whole: beside its place, on the disk, then renamed over it. */
async function writeWhole(path: string, text: string): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const beside = `${path}.tmp`;
  const file = await open(beside, "w", 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(beside, path);
  // The names too, where the system can: Windows can't open a folder for this
  // (see flush in data-dir.ts), nor some network folders. Without it a power
  // cut can bring the earlier bookmark back, which is only further behind.
  if (process.platform !== "win32") {
    const names = await open(folder, constants.O_RDONLY).catch(() => undefined);
    await names?.sync().catch(() => undefined);
    await names?.close();
  }
}

const key = (mark: Mark) => `${mark.instanceId} ${mark.seq} ${mark.entry ?? ""}`;

export class Bookmarks {
  readonly #options: BookmarksOptions;
  /** What the last bookmark written says, by database: in the data directory, and in the backups folder. */
  readonly #saved = new Map<string, string>();
  readonly #savedBackup = new Map<string, string>();
  /** Per database, one thing at a time: a save never writes over a replacement's note. */
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #failed = new Map<string, string>();
  #dataProblem: string | undefined;
  #backupsProblem: string | undefined;
  /** Calls to the backups folder that took too long and haven't come back: nothing more is asked of it until they do. */
  #hung = 0;
  #timer: NodeJS.Timeout | undefined;
  #ticking: Promise<void> | undefined;
  #backupAt = 0;

  constructor(options: BookmarksOptions) {
    this.#options = options;
  }

  /** Why bookmarks can't be kept, in each place; null where they can. */
  get problems(): { readonly data: string | null; readonly backups: string | null } {
    return { data: this.#dataProblem ?? null, backups: this.#backupsProblem ?? null };
  }

  get hasBackupsFolder(): boolean {
    return this.#options.backupsFolder !== undefined;
  }

  #dataPath(databaseId: string): string {
    return join(this.#options.folder, `${databaseId}.json`);
  }

  #backupPath(databaseId: string, instanceId: string): string | undefined {
    const { backupsFolder } = this.#options;
    return backupsFolder === undefined ? undefined : join(backupsFolder, "bookmarks", `${databaseId}.${instanceId}.json`);
  }

  #setProblem(where: "data" | "backups", error: unknown): void {
    const problem = error === undefined ? undefined : folderProblem(error);
    const before = where === "data" ? this.#dataProblem : this.#backupsProblem;
    if (problem === before) return;
    if (where === "data") this.#dataProblem = problem;
    else this.#backupsProblem = problem;
    const folder = where === "data" ? this.#options.folder : join(this.#options.backupsFolder ?? "", "bookmarks");
    this.#options.log(
      problem === undefined
        ? `Bookmarks are kept in ${folder} again`
        : `Bookmarks can't be kept in ${folder}: ${problem}. Until they can, ${where === "data" ? "an old database file put back" : "an old copy of the whole data directory put back"} may not be noticed at the next start`,
    );
  }

  /** Runs work on the backups folder, for at most FOLDER_TIMEOUT_MS. */
  async #onBackups<T>(work: () => Promise<T>): Promise<T> {
    if (this.#hung > 0) throw new Error("it doesn't answer");
    const running = work();
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        running,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            this.#hung++;
            const back = () => void this.#hung--;
            running.then(back, back);
            reject(new Error("it doesn't answer"));
          }, this.#options.folderTimeoutMs ?? FOLDER_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  #inTurn<T>(databaseId: string, work: () => Promise<T>): Promise<T> {
    const run = (this.#turns.get(databaseId) ?? Promise.resolve()).then(work, work);
    this.#turns.set(
      databaseId,
      run.catch(() => undefined),
    );
    return run;
  }

  async #read(databaseId: string): Promise<Read> {
    let text: string;
    try {
      text = await readFile(this.#dataPath(databaseId), "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "none" } : { kind: "damaged" };
    }
    const kept = parseKept(text, databaseId);
    return kept === undefined ? { kind: "damaged" } : { kind: "kept", kept };
  }

  async #readBackup(databaseId: string, instanceId: string): Promise<Kept | undefined> {
    const path = this.#backupPath(databaseId, instanceId);
    if (path === undefined) return undefined;
    try {
      const kept = parseKept(await this.#onBackups(() => readFile(path, "utf8")), databaseId);
      return kept?.mark?.instanceId === instanceId ? kept : undefined;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ENOENT") this.#setProblem("backups", error);
      return undefined;
    }
  }

  /** For a replacement that didn't finish: where the live file was moved to. */
  async unfinished(databaseId: string): Promise<{ readonly aside: string | null } | undefined> {
    const read = await this.#read(databaseId);
    return read.kind === "kept" && read.kept.replacing ? { aside: read.kept.aside } : undefined;
  }

  /** Holds the database file at path against its bookmarks. Reads only. Throws what the driver does for a file it can't read. */
  async check(databaseId: string, path: string): Promise<Verdict> {
    const { driver, serverDb } = this.#options;
    const storage = serverFile(path);
    const file = await driver.call("database.inspect", { storage });
    // Another database in it, which opening it says.
    if (file.databaseId !== databaseId) return { kind: "good" };
    const against = async (kept: Kept, mark: Mark, by: "data" | "backups"): Promise<Verdict | undefined> => {
      const bookmark: JsonObject = { ...mark };
      const { wentBack } = await driver.call("database.inspect", { storage, bookmark });
      return wentBack === null
        ? undefined
        : { kind: "old", by, bookmark, instanceId: file.instanceId, level: file.level, why: wentBack.why, fileChangeAt: file.lastChangeAt, lastKnownAt: kept.savedAt, fileSeq: file.lastSeq, lastKnownSeq: mark.seq };
    };
    const read = await this.#read(databaseId);
    // The server's own record says whether there should be one for this
    // identity: a file restored from a set, or from before bookmarks, never
    // had one.
    const lost = read.kind === "damaged" || (read.kind === "none" && serverDb.record("bookmarked", databaseId)?.["instanceId"] === file.instanceId);
    const mark = read.kind === "kept" ? read.kept.mark : null;
    let found: Verdict | undefined;
    if (read.kind === "kept" && mark !== null && !(read.kept.replacing && mark.instanceId !== file.instanceId)) {
      found = await against(read.kept, mark, "data");
    }
    // The one in the backups folder counts if it is of the same identity and further on.
    const second = await this.#readBackup(databaseId, file.instanceId);
    if (second?.mark != null && !(mark?.instanceId === file.instanceId && mark.seq >= second.mark.seq)) {
      const other = await against(second, second.mark, found === undefined && !lost ? "backups" : "data");
      if (other !== undefined) found = other;
    }
    if (found !== undefined) return found;
    return lost && second === undefined ? { kind: "unsure" } : { kind: "good" };
  }

  async #mark(handle: string): Promise<Mark> {
    const { bookmark } = await this.#options.driver.call("sync.bookmark", { handle, principal: SERVER_PRINCIPAL });
    const mark = readMark(bookmark);
    if (mark === undefined) throw new Error("The driver's bookmark isn't one");
    return mark;
  }

  async #write(path: string, kept: Kept): Promise<void> {
    await writeWhole(path, `${JSON.stringify({ format: FORMAT, databaseId: kept.databaseId, bookmark: kept.mark, savedAt: kept.savedAt, replacing: kept.replacing, aside: kept.aside })}\n`);
  }

  async #writeData(kept: Kept): Promise<void> {
    try {
      await this.#write(this.#dataPath(kept.databaseId), kept);
    } catch (error) {
      this.#setProblem("data", error);
      throw error;
    }
    this.#setProblem("data", undefined);
  }

  async #save(databaseId: string, handle: string, backup: boolean): Promise<void> {
    const mark = await this.#mark(handle);
    const now = key(mark);
    const data = this.#saved.get(databaseId) !== now;
    const path = backup && this.#savedBackup.get(databaseId) !== now ? this.#backupPath(databaseId, mark.instanceId) : undefined;
    if (!data && path === undefined) return;
    // A file that takes no changes (a backup put in place, say) isn't where
    // the database is: the bookmark stays as it was.
    if (readOnlyState(await this.#options.driver.call("sync.state", { handle, principal: SERVER_PRINCIPAL })) !== undefined) return;
    const kept: Kept = { databaseId, mark, savedAt: this.#options.now().toISOString(), replacing: false, aside: null };
    let failed: unknown;
    if (data) {
      try {
        await this.#writeData(kept);
        const had = this.#options.serverDb.record("bookmarked", databaseId);
        if (had?.["instanceId"] !== mark.instanceId) await this.#options.serverDb.putRecord("bookmarked", { databaseId, instanceId: mark.instanceId });
        this.#saved.set(databaseId, now);
      } catch (error) {
        failed = error;
      }
    }
    if (path !== undefined) {
      try {
        await this.#onBackups(() => this.#write(path, kept));
        this.#savedBackup.set(databaseId, now);
        this.#setProblem("backups", undefined);
      } catch (error) {
        this.#setProblem("backups", error);
      }
    }
    if (failed !== undefined) throw failed;
  }

  /** Logs once why a database gave no bookmark. A folder's problem is logged already, and one closed meanwhile is none. */
  #notKept(databaseId: string, error: unknown): void {
    if (!(error instanceof DriverError) || error.code === "UNKNOWN_HANDLE" || this.#failed.get(databaseId) === error.message) return;
    this.#failed.set(databaseId, error.message);
    this.#options.log(`The bookmark of database ${databaseId} wasn't kept: ${error.message}`);
  }

  /**
   * Keeps a database's bookmark, if it changed. Never rejects: what goes
   * wrong is logged and in problems, and the next save tries again.
   */
  save(databaseId: string, options: { readonly backup?: boolean } = {}): Promise<void> {
    return this.#inTurn(databaseId, async () => {
      const handle = this.#options.handle(databaseId);
      if (handle === undefined) return;
      try {
        await this.#save(databaseId, handle, options.backup === true);
        this.#failed.delete(databaseId);
      } catch (error) {
        this.#notKept(databaseId, error);
      }
    });
  }

  /**
   * Says a database's file is about to be replaced on purpose, before it is
   * touched; handle is the live file's, if it is open. Rejects if that can't
   * be kept: the new file would look like an old one if the server stopped.
   */
  replacing(databaseId: string, handle: string | undefined, aside: string | null): Promise<void> {
    return this.#inTurn(databaseId, async () => {
      const read = await this.#read(databaseId);
      let mark = read.kind === "kept" ? read.kept.mark : null;
      if (handle !== undefined && readOnlyState(await this.#options.driver.call("sync.state", { handle, principal: SERVER_PRINCIPAL })) === undefined) mark = await this.#mark(handle);
      await this.#writeData({ databaseId, mark, savedAt: this.#options.now().toISOString(), replacing: true, aside });
      this.#saved.delete(databaseId);
    });
  }

  /** The database's file is in place, open under this handle: its bookmark starts from there. Never rejects. */
  inPlace(databaseId: string, handle: string): Promise<void> {
    return this.#inTurn(databaseId, async () => {
      this.#saved.delete(databaseId);
      await this.#save(databaseId, handle, false).catch((error: unknown) => this.#notKept(databaseId, error));
    });
  }

  /** Makes any file of this identity count as an old one, until inPlace: for one found old that is changed before it gets its new identity. */
  asOld(databaseId: string, instanceId: string, savedAt: string): Promise<JsonObject> {
    return this.#inTurn(databaseId, async () => {
      const mark: Mark = { instanceId, seq: Number.MAX_SAFE_INTEGER, entry: null };
      await this.#writeData({ databaseId, mark, savedAt, replacing: false, aside: null });
      return { ...mark };
    });
  }

  /** Forgets a database taken off this server. */
  forget(databaseId: string, instanceId: string | undefined): Promise<void> {
    return this.#inTurn(databaseId, async () => {
      this.#saved.delete(databaseId);
      this.#savedBackup.delete(databaseId);
      await rm(this.#dataPath(databaseId), { force: true }).catch(() => undefined);
      await this.#options.serverDb.deleteRecord("bookmarked", databaseId);
      const path = instanceId === undefined ? undefined : this.#backupPath(databaseId, instanceId);
      if (path !== undefined) await this.#onBackups(() => rm(path, { force: true })).catch(() => undefined);
    });
  }

  async saveAll(databaseIds: readonly string[], options: { readonly backup?: boolean } = {}): Promise<void> {
    for (const databaseId of databaseIds) await this.save(databaseId, options);
  }

  /** Looks at the databases every few seconds, without keeping the process alive. */
  start(databaseIds: () => readonly string[]): void {
    const look = () => {
      if (this.#ticking !== undefined) return;
      const backup = Date.now() - this.#backupAt >= BACKUP_SAVE_MS;
      if (backup) this.#backupAt = Date.now();
      this.#ticking = this.saveAll(databaseIds(), { backup }).finally(() => {
        this.#ticking = undefined;
      });
    };
    look();
    this.#timer = setInterval(look, SAVE_MS);
    this.#timer.unref();
  }

  /** Stops looking, and waits for a look under way. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    await this.#ticking;
  }
}
