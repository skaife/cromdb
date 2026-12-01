// The servers, links and deployment record in the directory, kept in memory
// like the people (directory.ts) and read again after every sync round.
// Reached only through the driver, as "cromdb-server".
//
// A document in conflict is read as every authorized version merged
// (servers.ts). Only the directory's home resolves conflicts, as
// housekeeping; the other servers merge as they read.

import { randomUUID } from "node:crypto";
import { DriverError, type DocumentData, type Driver, type FieldTypes, type JsonObject } from "@cromdb/driver";
import { SERVER_PRINCIPAL, type Log } from "./directory.js";
import { ackFor, confirmRecord, homeState, moveRecord, takeoverRecord, type HomeMark, type HomeRecord, type HomeState } from "./home.js";
import {
  deploymentContent,
  DIRECTORY_HOME,
  linkContent,
  mergeDeployments,
  mergeLinks,
  mergeServers,
  readDeployment,
  readLink,
  readServer,
  serverContent,
  type DeploymentRecord,
  type LinkRecord,
  type ServerRecord,
} from "./servers.js";

const SERVER_ONLY = [SERVER_PRINCIPAL.id];
const PAGE = 1000;
const WRITE_ATTEMPTS = 3;

interface Entry<T> {
  readonly value: T;
  readonly documentId: string;
  readonly version: string;
  /** The conflict's version when the document is in conflict, else null. */
  readonly conflictVersion: string | null;
}

/** A refusal of a change to the servers, links or homes, with a code the API turns into its error. */
export class DeploymentError extends Error {
  readonly code: "NOT_FOUND" | "NOT_HOME" | "HOME_NOT_REMOVED" | "SERVER_REMOVED" | "NOT_ALLOWED";
  constructor(code: DeploymentError["code"], message: string) {
    super(message);
    this.name = "DeploymentError";
    this.code = code;
  }
}

interface Kind<T> {
  readonly type: string;
  read(content: JsonObject): T | undefined;
  merge(versions: readonly T[]): T;
  content(value: T): { content: JsonObject; fieldTypes: FieldTypes };
}

const SERVER: Kind<ServerRecord> = { type: "server", read: readServer, merge: mergeServers, content: serverContent };
const LINK: Kind<LinkRecord> = { type: "link", read: readLink, merge: mergeLinks, content: linkContent };
const DEPLOYMENT: Kind<DeploymentRecord> = { type: "deployment", read: readDeployment, merge: mergeDeployments, content: deploymentContent };

export interface DeploymentOptions {
  readonly driver: Driver;
  /** The directory's open handle. */
  readonly handle: string;
  /** This server. */
  readonly serverId: string;
  readonly log: Log;
}

export class Deployment {
  readonly #driver: Driver;
  readonly #handle: string;
  readonly serverId: string;
  /** The directory's handle, for tests. */
  get handleForTests(): string {
    return this.#handle;
  }
  readonly #log: Log;
  #servers = new Map<string, Entry<ServerRecord>>();
  #links = new Map<string, Entry<LinkRecord>>();
  #deployment: Entry<DeploymentRecord> | undefined;
  #queue: Promise<void> = Promise.resolve();

  private constructor(options: DeploymentOptions) {
    this.#driver = options.driver;
    this.#handle = options.handle;
    this.serverId = options.serverId;
    this.#log = options.log;
  }

  static async load(options: DeploymentOptions): Promise<Deployment> {
    const deployment = new Deployment(options);
    await deployment.reload();
    return deployment;
  }

  get #on() {
    return { handle: this.#handle, principal: SERVER_PRINCIPAL };
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #find(type: string, inConflict?: boolean): Promise<DocumentData[]> {
    const documents: DocumentData[] = [];
    let after: string | undefined;
    do {
      const page = await this.#driver.call("documents.find", {
        ...this.#on,
        filter: { ...(inConflict === undefined ? {} : { inConflict }), where: { type } },
        limit: PAGE,
        ...(after === undefined ? {} : { after }),
      });
      documents.push(...page.documents);
      after = page.next ?? undefined;
    } while (after !== undefined);
    return documents;
  }

  async #entry<T>(kind: Kind<T>, document: DocumentData, inConflict: boolean): Promise<Entry<T> | undefined> {
    if (!inConflict) {
      const value = kind.read(document.content);
      if (value === undefined) {
        this.#log(`Directory document ${document.id} (${kind.type}) is skipped: it is unreadable`);
        return undefined;
      }
      return { value, documentId: document.id, version: document.version, conflictVersion: null };
    }
    const { conflict } = await this.#driver.call("conflicts.get", { ...this.#on, id: document.id });
    if (conflict === null) return this.#entry(kind, document, false);
    const versions = conflict.versions.filter((version) => version.authorized && !version.deleted).map((version) => kind.read(version.document.content));
    const readable = versions.filter((value) => value !== undefined);
    if (readable.length === 0) {
      this.#log(`Directory document ${document.id} (${kind.type}) is skipped: no version of it is readable`);
      return undefined;
    }
    let value: T;
    try {
      value = kind.merge(readable);
    } catch (error) {
      this.#log(`Directory document ${document.id} (${kind.type}) is skipped: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
    return { value, documentId: document.id, version: document.version, conflictVersion: conflict.version };
  }

  async #readAll<T>(kind: Kind<T>): Promise<Entry<T>[]> {
    const conflicted = new Set((await this.#find(kind.type, true)).map((document) => document.id));
    const entries: Entry<T>[] = [];
    for (const document of await this.#find(kind.type)) {
      const entry = await this.#entry(kind, document, conflicted.has(document.id));
      if (entry !== undefined) entries.push(entry);
    }
    return entries;
  }

  /** Reads every server, link and the deployment record again. */
  async reload(): Promise<void> {
    const servers = new Map<string, Entry<ServerRecord>>();
    for (const entry of await this.#readAll(SERVER)) {
      const other = servers.get(entry.value.serverId);
      // Two documents of one server (a fault): the first keeps its place, both merged.
      servers.set(entry.value.serverId, other === undefined ? entry : { ...other, value: mergeServers([other.value, entry.value]) });
    }
    const links = new Map<string, Entry<LinkRecord>>();
    for (const entry of await this.#readAll(LINK)) {
      const other = links.get(entry.value.linkId);
      links.set(entry.value.linkId, other === undefined ? entry : { ...other, value: mergeLinks([other.value, entry.value]) });
    }
    let deployment: Entry<DeploymentRecord> | undefined;
    for (const entry of await this.#readAll(DEPLOYMENT)) {
      deployment = deployment === undefined ? entry : { ...deployment, value: mergeDeployments([deployment.value, entry.value]) };
    }
    this.#servers = servers;
    this.#links = links;
    this.#deployment = deployment;
  }

  // -------------------------------------------------------------------------
  // Reading

  servers(): ServerRecord[] {
    return [...this.#servers.values()].map((entry) => entry.value);
  }

  server(serverId: string): ServerRecord | undefined {
    return this.#servers.get(serverId)?.value;
  }

  /** This server's own record; undefined before it is written. */
  get self(): ServerRecord | undefined {
    return this.server(this.serverId);
  }

  /** The servers that aren't removed. */
  remaining(): ServerRecord[] {
    return this.servers().filter((server) => server.removed === null);
  }

  links(): LinkRecord[] {
    return [...this.#links.values()].map((entry) => entry.value);
  }

  link(linkId: string): LinkRecord | undefined {
    return this.#links.get(linkId)?.value;
  }

  /** The newest link record from runner to peer, if any. */
  linkBetween(runner: string, peer: string): LinkRecord | undefined {
    return this.links()
      .filter((link) => link.runner === runner && link.peer === peer)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0];
  }

  get deployment(): DeploymentRecord | undefined {
    return this.#deployment?.value;
  }

  /** How many of the documents read are in conflict. */
  get conflicts(): number {
    return [...this.#servers.values(), ...this.#links.values(), ...(this.#deployment === undefined ? [] : [this.#deployment])].filter((entry) => entry.conflictVersion !== null).length;
  }

  /** Each server's mark of a home, by serverId. */
  marks(key: string): Map<string, HomeMark> {
    const marks = new Map<string, HomeMark>();
    for (const server of this.servers()) {
      const mark = Object.hasOwn(server.homes, key) ? server.homes[key] : undefined;
      if (mark !== undefined) marks.set(server.serverId, mark);
    }
    return marks;
  }

  /** Where this server stands with the directory's home; undefined before the deployment record exists. */
  directoryHome(): HomeState | undefined {
    const record = this.deployment?.home;
    if (record === undefined) return undefined;
    return homeState({ record, self: this.serverId, remaining: this.remaining().map((server) => server.serverId), marks: this.marks(DIRECTORY_HOME) });
  }

  /** Whether this server may do the directory's housekeeping now. */
  get isDirectoryHome(): boolean {
    return this.directoryHome()?.kind === "home";
  }

  // -------------------------------------------------------------------------
  // Writing

  async #write<T>(kind: Kind<T>, entry: Entry<T> | undefined, value: T): Promise<void> {
    const written = kind.content(value);
    if (entry === undefined) {
      await this.#driver.call("documents.create", { ...this.#on, ...written, readers: SERVER_ONLY, writers: SERVER_ONLY });
    } else if (entry.conflictVersion === null) {
      await this.#driver.call("documents.save", { ...this.#on, id: entry.documentId, ifVersion: entry.version, ...written, readers: SERVER_ONLY, writers: SERVER_ONLY });
    } else {
      await this.#driver.call("conflicts.resolveWithContent", {
        ...this.#on,
        id: entry.documentId,
        conflictVersion: entry.conflictVersion,
        ...written,
        readers: SERVER_ONLY,
        writers: SERVER_ONLY,
      });
    }
  }

  /**
   * Changes a record: change gets it as read now and returns the new one, or
   * the same object for no change. Read again and retried if someone else
   * wrote it in between.
   */
  async #change<T>(kind: Kind<T>, find: () => Entry<T> | undefined, change: (current: T | undefined) => T | undefined): Promise<T | undefined> {
    for (let attempt = 1; ; attempt++) {
      const entry = find();
      const next = change(entry?.value);
      if (next === undefined || next === entry?.value) return entry?.value;
      try {
        await this.#write(kind, entry, next);
      } catch (error) {
        if (error instanceof DriverError && error.code === "STALE_DOCUMENT" && attempt < WRITE_ATTEMPTS) {
          await this.reload();
          continue;
        }
        throw error;
      }
      await this.reload();
      return next;
    }
  }

  /** Writes a server's record: change gets the record as read now (undefined if there is none). */
  changeServer(serverId: string, change: (current: ServerRecord | undefined) => ServerRecord | undefined): Promise<ServerRecord | undefined> {
    return this.#serial(() => this.#change(SERVER, () => this.#servers.get(serverId), change));
  }

  changeLink(linkId: string, change: (current: LinkRecord | undefined) => LinkRecord | undefined): Promise<LinkRecord | undefined> {
    return this.#serial(() => this.#change(LINK, () => this.#links.get(linkId), change));
  }

  #changeDeployment(change: (current: DeploymentRecord | undefined) => DeploymentRecord | undefined): Promise<DeploymentRecord | undefined> {
    return this.#change(DEPLOYMENT, () => this.#deployment, change);
  }

  /**
   * Makes the deployment record if the directory has none: the server that
   * started the deployment, or a 0.5.0 server at its first start since, is
   * the directory's home.
   */
  ensureDeployment(deploymentId: string, now: Date, by: string): Promise<DeploymentRecord | undefined> {
    return this.#serial(() =>
      this.#changeDeployment((current) =>
        current !== undefined ? current : { deploymentId, home: { generation: 1, home: this.serverId, kind: "start", at: now.toISOString(), by, on: this.serverId } },
      ),
    );
  }

  /** Brings this server's own ack of the directory's home up to date. Returns whether it wrote. */
  async acknowledgeHomes(now: Date): Promise<boolean> {
    const record = this.deployment?.home;
    if (record === undefined || this.self === undefined) return false;
    const current = this.self.homes[DIRECTORY_HOME]?.ack;
    const ack = ackFor(record, current);
    if (ack === undefined) return false;
    await this.changeServer(this.serverId, (server) => {
      if (server === undefined) return undefined;
      const mark = server.homes[DIRECTORY_HOME] ?? {};
      if (ackFor(record, mark.ack) === undefined) return server;
      return { ...server, homes: { ...server.homes, [DIRECTORY_HOME]: { ...mark, ack } }, changedAt: now.toISOString(), changedOn: this.serverId };
    });
    return true;
  }

  /** Moves the directory's home to another remaining server: only by the home. */
  moveDirectoryHome(to: string, by: string, now: Date): Promise<HomeRecord> {
    return this.#serial(async () => {
      const state = this.directoryHome();
      if (state?.kind !== "home") throw new DeploymentError("NOT_HOME", "Only the directory's home can move it");
      const target = this.server(to);
      if (target === undefined) throw new DeploymentError("NOT_FOUND", `There is no server ${to}`);
      if (target.removed !== null) throw new DeploymentError("SERVER_REMOVED", `${target.name} was removed`);
      if (to === this.serverId) throw new DeploymentError("NOT_ALLOWED", "This server is the home already");
      const written = await this.#changeDeployment((current) => (current === undefined ? undefined : { ...current, home: moveRecord(current.home, to, by, this.serverId, now.toISOString()) }));
      return (written as DeploymentRecord).home;
    });
  }

  /**
   * Takes the directory's home over, after its server was removed: writes
   * the takeover, and this server's own ack and mark of it. The home is
   * pending until every other remaining server acknowledges it.
   */
  takeOverDirectoryHome(by: string, now: Date): Promise<HomeRecord> {
    return this.#serial(async () => {
      const current = this.deployment;
      if (current === undefined) throw new DeploymentError("NOT_FOUND", "The directory has no deployment record");
      const home = this.server(current.home.home);
      if (current.home.home === this.serverId) throw new DeploymentError("NOT_ALLOWED", "This server is the directory's home already");
      if (home !== undefined && home.removed === null) {
        throw new DeploymentError("HOME_NOT_REMOVED", `The directory's home, ${home.name}, wasn't removed. Remove it first, or ask it to move the home.`);
      }
      if (this.self?.removed !== null) throw new DeploymentError("SERVER_REMOVED", "This server was removed");
      const record = takeoverRecord(current.home, this.serverId, by, now.toISOString());
      await this.#change(SERVER, () => this.#servers.get(this.serverId), (server) =>
        server === undefined
          ? undefined
          : {
              ...server,
              homes: { ...server.homes, [DIRECTORY_HOME]: { ack: { generation: record.generation, home: this.serverId }, tookOver: record.generation } },
              changedAt: now.toISOString(),
              changedOn: this.serverId,
            },
      );
      await this.#changeDeployment((deployment) => (deployment === undefined ? undefined : { ...deployment, home: record }));
      return record;
    });
  }

  /**
   * Confirms a pending takeover: when every other server acknowledged it,
   * or at once when a server admin overrides the wait. Writes this server's
   * own ack of the confirmed generation too.
   */
  confirmDirectoryHome(by: string, now: Date, override: boolean): Promise<HomeRecord> {
    return this.#serial(async () => {
      const state = this.directoryHome();
      const current = this.deployment;
      if (current === undefined || state?.kind !== "pending") throw new DeploymentError("NOT_ALLOWED", "This server isn't waiting to become the directory's home");
      if (!override && state.waitingFor.length > 0) throw new DeploymentError("NOT_ALLOWED", "Not every server has acknowledged the takeover yet");
      const record = confirmRecord(current.home, this.serverId, by, now.toISOString());
      await this.#change(SERVER, () => this.#servers.get(this.serverId), (server) =>
        server === undefined
          ? undefined
          : { ...server, homes: { ...server.homes, [DIRECTORY_HOME]: { ...server.homes[DIRECTORY_HOME], ack: { generation: record.generation, home: this.serverId } } }, changedAt: now.toISOString(), changedOn: this.serverId },
      );
      await this.#changeDeployment((deployment) => (deployment === undefined ? undefined : { ...deployment, home: record }));
      return record;
    });
  }

  /** A new link record, run by this server. */
  addLink(peer: string, linkId: string, by: string, now: Date): Promise<LinkRecord | undefined> {
    const at = now.toISOString();
    return this.changeLink(linkId, (current) =>
      current !== undefined
        ? { ...current, status: "active", statusAt: at, statusBy: by, changedAt: at, changedOn: this.serverId }
        : { linkId, runner: this.serverId, peer, createdAt: at, createdBy: by, status: "active", statusAt: at, statusBy: by, changedAt: at, changedOn: this.serverId },
    );
  }

  /**
   * Resolves every server, link and deployment record in conflict with its
   * merged value: the directory home's housekeeping. Returns how many.
   */
  resolveConflicts(): Promise<number> {
    return this.#serial(async () => {
      let resolved = 0;
      const all: [Kind<never>, Entry<unknown>][] = [
        ...[...this.#servers.values()].map((entry) => [SERVER, entry] as [Kind<never>, Entry<unknown>]),
        ...[...this.#links.values()].map((entry) => [LINK, entry] as [Kind<never>, Entry<unknown>]),
        ...(this.#deployment === undefined ? [] : [[DEPLOYMENT, this.#deployment] as [Kind<never>, Entry<unknown>]]),
      ];
      for (const [kind, entry] of all) {
        if (entry.conflictVersion === null) continue;
        try {
          await this.#write(kind, entry as Entry<never>, entry.value as never);
          resolved++;
        } catch (error) {
          // Changed meanwhile: the next round's housekeeping tries again.
          if (!(error instanceof DriverError && (error.code === "STALE_DOCUMENT" || error.code === "NOT_FOUND"))) throw error;
        }
      }
      if (resolved > 0) await this.reload();
      return resolved;
    });
  }
}

/** A new link ID. */
export function newLinkId(): string {
  return randomUUID();
}
