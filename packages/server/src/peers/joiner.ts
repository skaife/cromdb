// A server set up to join a deployment: until a server admin of the server
// it asked approves it, it serves only its waiting screen, and asks every
// few seconds.
//
//   1. It sends a join request (signed with its own key) and learns the
//      other server's name and fingerprint, shown on its waiting screen and
//      in its log, so its operator can check it reached the right server.
//   2. It asks how the request stands (signed). Refused: it stops asking
//      and says so. Expired: it sends a new request.
//   3. Approved: it makes its replica of the directory from the ticket,
//      keeps the token for its link to that server, runs a first sync round
//      (so everyone invited there can log in here), and only then writes its
//      identity, which ends the joining state.
//
// Every step is kept in the server database's join document, so a restart
// goes on from where it was.

import { existsSync } from "node:fs";
import type { Driver, JsonObject } from "@cromdb/driver";
import type { Fetch } from "../auth/oidc.js";
import type { DataPaths } from "../data-dir.js";
import { SERVER_PRINCIPAL } from "../directory/directory.js";
import type { Settings } from "../settings.js";
import { openServerFile, serverFile } from "../store/open.js";
import type { Identity, ServerDb } from "../store/server-db.js";
import { callPeer, PeerCallError, signed } from "./client.js";
import { fingerprint, publicKeyOf } from "./keys.js";
import type { Approval } from "./peers.js";
import { syncRound, type PeerSync } from "./round.js";
import { runLinkContent } from "./tokens.js";

/** How often a joining server asks. */
export const JOIN_POLL_MS = 5_000;

export type JoinStep = "asking" | "waiting" | "refused" | "approved";

/** What the waiting screen shows. */
export interface JoiningView {
  readonly state: JoinStep;
  readonly since: string;
  readonly server: { readonly name: string; readonly publicUrl: string; readonly fingerprint: string };
  readonly joining: {
    readonly address: string;
    readonly serverId: string | null;
    readonly name: string | null;
    readonly publicUrl: string | null;
    readonly fingerprint: string | null;
  };
  readonly reason: string | null;
  readonly lastError: string | null;
}

/** The join document's fields. */
interface JoinRecord {
  readonly serverId: string;
  readonly address: string;
  readonly startedAt: string;
  readonly state: JoinStep;
  readonly requestId: string | null;
  readonly reason: string | null;
  readonly peer: { readonly serverId: string; readonly name: string; readonly publicUrl: string; readonly fingerprint: string } | null;
  readonly approval: Approval | null;
}

function text(content: JsonObject, key: string): string | null {
  const value = Object.hasOwn(content, key) ? content[key] : undefined;
  return typeof value === "string" ? value : null;
}

export function readJoinRecord(content: JsonObject): JoinRecord {
  const state = text(content, "state");
  const peer = Object.hasOwn(content, "peer") ? content["peer"] : null;
  const approval = Object.hasOwn(content, "approval") ? content["approval"] : null;
  return {
    serverId: text(content, "serverId") ?? "",
    address: text(content, "address") ?? "",
    startedAt: text(content, "startedAt") ?? "",
    state: state === "waiting" || state === "refused" || state === "approved" ? state : "asking",
    requestId: text(content, "requestId"),
    reason: text(content, "reason"),
    peer: typeof peer === "object" && peer !== null && !Array.isArray(peer) ? (peer as unknown as JoinRecord["peer"]) : null,
    approval: typeof approval === "object" && approval !== null && !Array.isArray(approval) ? (approval as unknown as Approval) : null,
  };
}

/** The join document setup writes. */
export function newJoinRecord(serverId: string, address: string, now: Date): JsonObject {
  return { serverId, address, startedAt: now.toISOString(), state: "asking", requestId: null, reason: null, peer: null, approval: null };
}

export interface JoinerOptions {
  readonly driver: Driver;
  readonly serverDb: ServerDb;
  readonly paths: DataPaths;
  readonly settings: Settings;
  readonly version: string;
  readonly levels: { readonly min: number; readonly max: number };
  readonly fetch: Fetch;
  readonly now: () => Date;
  readonly log: (message: string) => void;
  readonly pollMs?: number;
}

export class Joiner {
  readonly #options: JoinerOptions;
  readonly #privateKey: string;
  readonly publicKey: string;
  #lastError: string | null = null;
  #stopped = false;
  #wake: (() => void) | undefined;

  constructor(options: JoinerOptions) {
    this.#options = options;
    const key = options.serverDb.serverKey;
    if (key === undefined) throw new Error("The server has no key pair");
    this.#privateKey = key;
    this.publicKey = publicKeyOf(key);
  }

  get #record(): JoinRecord {
    const content = this.#options.serverDb.join;
    if (content === undefined) throw new Error("The server isn't joining");
    return readJoinRecord(content);
  }

  async #save(change: Partial<JoinRecord>): Promise<void> {
    await this.#options.serverDb.saveJoin({ ...(this.#record as unknown as JsonObject), ...(change as JsonObject) });
  }

  view(): JoiningView {
    const record = this.#record;
    const { settings } = this.#options;
    return {
      state: record.state,
      since: record.startedAt,
      server: { name: settings.serverName, publicUrl: settings.publicUrl, fingerprint: fingerprint(this.publicKey) },
      joining: {
        address: record.address,
        serverId: record.peer?.serverId ?? null,
        name: record.peer?.name ?? null,
        publicUrl: record.peer?.publicUrl ?? null,
        fingerprint: record.peer?.fingerprint ?? null,
      },
      reason: record.reason,
      lastError: record.state === "refused" ? null : this.#lastError,
    };
  }

  #failed(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== this.#lastError) this.#options.log(`Joining: ${message}`);
    this.#lastError = message;
  }

  #sleep(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, this.#options.pollMs ?? JOIN_POLL_MS);
      timer.unref();
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  stop(): void {
    this.#stopped = true;
    this.#wake?.();
  }

  /** Asks until approved and joined; resolves with the identity, or undefined if stopped first. */
  async run(): Promise<Identity | undefined> {
    const { log } = this.#options;
    const start = this.#record;
    log(`This server (fingerprint ${fingerprint(this.publicKey)}) is asking ${start.address} to join its deployment`);
    while (!this.#stopped) {
      const record = this.#record;
      try {
        if (record.state === "approved" && record.approval !== null) {
          const identity = await this.#finish(record.approval);
          this.#lastError = null;
          return identity;
        }
        if (record.state === "refused") {
          // Stops asking: set up again, or "cromdb-server join-again".
          await this.#sleep();
          continue;
        }
        if (record.requestId === null) {
          await this.#ask();
        } else {
          await this.#poll(record.requestId);
        }
        this.#lastError = null;
      } catch (error) {
        this.#failed(error);
      }
      if (this.#record.state !== "approved") await this.#sleep();
    }
    return undefined;
  }

  async #ask(): Promise<void> {
    const { settings, now } = this.#options;
    const record = this.#record;
    const body = signed(
      this.#privateKey,
      {
        serverId: record.serverId,
        name: settings.serverName,
        publicUrl: settings.publicUrl,
        publicKey: this.publicKey,
        version: this.#options.version,
        levels: { ...this.#options.levels },
        issuer: settings.oidcIssuer,
      },
      now(),
    );
    try {
      const answer = await callPeer<{ requestId: string; serverId: string; name: string; publicUrl: string; fingerprint: string }>(this.#options.fetch, record.address, "/join", { body });
      await this.#save({ state: "waiting", requestId: answer.requestId, peer: { serverId: answer.serverId, name: answer.name, publicUrl: answer.publicUrl, fingerprint: answer.fingerprint } });
      this.#options.log(`Asked ${answer.name} (${record.address}, fingerprint ${answer.fingerprint}) to join; waiting for a server admin there to approve`);
    } catch (error) {
      if (error instanceof PeerCallError && error.code === "JOIN_REFUSED") {
        await this.#save({ state: "refused", reason: error.message });
        this.#options.log(`Join refused by ${record.address}: ${error.message}`);
        return;
      }
      throw error;
    }
  }

  async #poll(requestId: string): Promise<void> {
    const record = this.#record;
    const body = signed(this.#privateKey, { requestId, serverId: record.serverId }, this.#options.now());
    let answer: { state: string; reason?: string; approval?: Approval };
    try {
      answer = await callPeer(this.#options.fetch, record.address, "/join/status", { body });
    } catch (error) {
      if (error instanceof PeerCallError && error.code === "NOT_FOUND") {
        // Expired there: ask again.
        await this.#save({ state: "asking", requestId: null });
        return;
      }
      throw error;
    }
    if (answer.state === "refused") {
      await this.#save({ state: "refused", reason: answer.reason ?? "Refused" });
      this.#options.log(`Join refused: ${answer.reason ?? "refused"}`);
    } else if (answer.state === "approved" && answer.approval !== undefined) {
      await this.#save({ state: "approved", approval: answer.approval });
      this.#options.log(`Join approved by ${answer.approval.peer.name}; making this server's replica of the directory`);
    }
  }

  async #finish(approval: Approval): Promise<Identity> {
    const { driver, paths, serverDb, now, log } = this.#options;
    const record = this.#record;
    const opened = existsSync(paths.directory)
      ? await openServerFile(driver, paths.directory, "the directory", log)
      : await driver.call("database.createFromTicket", { storage: serverFile(paths.directory), principal: SERVER_PRINCIPAL, ticket: approval.ticket });
    try {
      if (opened.databaseId !== approval.directoryDatabaseId) {
        throw new Error(`${paths.directory} holds database ${opened.databaseId}, not the deployment's directory ${approval.directoryDatabaseId}`);
      }
      const link = { linkId: approval.linkId, peer: approval.peer.serverId, peerUrl: record.address, token: approval.token, tokenIssuedAt: now().toISOString() };
      await serverDb.putRecord("peerLink", runLinkContent(link));
      const path = (what: string) => `/sync/${encodeURIComponent(approval.directoryDatabaseId)}/${what}`;
      const call = <T>(what: string, body: unknown) => callPeer<T>(this.#options.fetch, record.address, path(what), { body, token: approval.token });
      const peer: PeerSync = {
        hello: async (hello) => (await call<{ hello: JsonObject }>("hello", { hello })).hello,
        exportSince: async (since, limit) => (await call<{ batch: JsonObject }>("export", { since, limit })).batch,
        position: async (sourceInstanceId) => (await call<{ since: number }>("position", { sourceInstanceId })).since,
        apply: async (batch) => call<{ applied: number; skipped: number; hasMore: boolean }>("apply", { batch }),
      };
      let more = true;
      while (more) {
        const round = await syncRound(driver, opened.handle, peer);
        more = round.unfinished;
      }
    } finally {
      await driver.call("database.close", { handle: opened.handle });
    }
    const identity: Identity = { serverId: record.serverId, deploymentId: approval.deploymentId, createdAt: now().toISOString(), directoryDatabaseId: approval.directoryDatabaseId };
    await serverDb.finishJoin(identity);
    log(`Joined the deployment through ${approval.peer.name}: the directory is synced, and people can log in here`);
    return identity;
  }
}
