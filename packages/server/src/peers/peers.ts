// The other servers of the deployment: what this server does with them.
//
//   As the server called (P): it checks link tokens, answers the sync
//   calls for the directory, hands out tokens to servers of the deployment
//   that ask with a signed request, and takes join requests, which a server
//   admin approves or refuses.
//
//   As the server that runs a link (R): every syncIntervalSeconds it runs a
//   round with each peer it has a link to (round.ts), and keeps the result
//   for the Servers page. A token over 30 days old is swapped for a new one.
//
// After anything changes the directory (a round, or a peer's apply), the
// people and the servers are read again, and the follow-ups run: sessions of
// people no longer active end, this server acknowledges the directory's
// home, a pending takeover every server acknowledged is confirmed, and the
// directory's home does the housekeeping (resolving conflicts, merging two
// invitations of one email).

import { randomUUID } from "node:crypto";
import { DriverError, type Driver, type JsonObject } from "@cromdb/driver";
import type { Fetch } from "../auth/oidc.js";
import type { Sessions } from "../auth/sessions.js";
import { Deployment, DeploymentError, newLinkId } from "../directory/deployment.js";
import { SERVER_PRINCIPAL, type Directory } from "../directory/directory.js";
import { DIRECTORY_HOME, type ServerRecord } from "../directory/servers.js";
import type { ErrorCode } from "../http/schemas.js";
import type { Settings } from "../settings.js";
import type { Identity, ServerDb } from "../store/server-db.js";
import { compareTimes, isIsoTime } from "../text.js";
import { callPeer, PeerCallError, signed, type Signed } from "./client.js";
import { fingerprint, publicKeyOf, readPublicKey, verifyPayload } from "./keys.js";
import { RateLimit } from "./rate-limit.js";
import { exportFitting, syncRound, type PeerSync, type RoundResult } from "./round.js";
import {
  acceptedTokenContent,
  accepts,
  hashToken,
  newToken,
  OLD_TOKEN_MS,
  readAcceptedToken,
  readRunLink,
  ROTATE_AFTER_MS,
  runLinkContent,
  tokenLink,
  type AcceptedToken,
  type RunLink,
} from "./tokens.js";

/** How far a signed request's time may be from this server's. */
export const SIGNED_SKEW_MS = 5 * 60 * 1000;
/** How long a join request waits for a decision, and an approval or refusal for the joining server to collect. */
export const JOIN_REQUEST_MS = 24 * 60 * 60 * 1000;
/** At most this many join requests wait at once; a new one past it makes the oldest expire. */
export const MAX_PENDING_JOINS = 20;
/** How long a hello lets the batches of that database follow on that link. */
export const HELLO_VALID_MS = 10 * 60 * 1000;

/** The server calling a peer route, from its link's token. */
export interface PeerCaller {
  readonly serverId: string;
  readonly linkId: string;
}

/** A refusal of something another server or a server admin asked, with the API's error code. */
export class PeerError extends Error {
  readonly code: ErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  readonly retryAfter: number | undefined;
  constructor(code: ErrorCode, message: string, details?: Readonly<Record<string, unknown>>, retryAfter?: number) {
    super(message);
    this.name = "PeerError";
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

/** What a joining server sends, signed with its own key. */
export interface JoinPayload {
  readonly serverId: string;
  readonly name: string;
  readonly publicUrl: string;
  readonly publicKey: string;
  readonly version: string;
  readonly levels: { readonly min: number; readonly max: number };
  readonly issuer: string;
  readonly at: string;
  readonly nonce: string;
}

/** What an approved joining server collects. */
export interface Approval {
  readonly deploymentId: string;
  readonly directoryDatabaseId: string;
  readonly ticket: JsonObject;
  readonly linkId: string;
  readonly token: string;
  /** The server that approved it, which it calls. */
  readonly peer: { readonly serverId: string; readonly name: string; readonly publicUrl: string; readonly publicKey: string };
}

export type JoinRequestState = "pending" | "approved" | "refused";

/** A join request this server received, as kept in its server database. */
export interface JoinRequest {
  readonly requestId: string;
  readonly serverId: string;
  readonly name: string;
  readonly publicUrl: string;
  readonly publicKey: string;
  readonly version: string;
  readonly levels: { readonly min: number; readonly max: number };
  /** Where the request came from. */
  readonly address: string;
  readonly receivedAt: string;
  readonly expiresAt: string;
  readonly state: JoinRequestState;
  readonly decidedBy: string | null;
  readonly decidedAt: string | null;
  readonly approval: Approval | null;
}

/** How the last rounds with one peer went, for the Servers page. Kept in memory only. */
export interface LinkStatus {
  readonly linkId: string;
  readonly peer: string;
  readonly lastAttemptAt: string | null;
  readonly lastSuccessAt: string | null;
  /** Whether the last round reached the peer, and since when that has been so. */
  readonly reachable: boolean | null;
  readonly since: string | null;
  readonly error: { readonly failure: string; readonly code: string | null; readonly message: string } | null;
  readonly received: number;
  readonly sent: number;
  readonly running: boolean;
}

export interface PeersOptions {
  readonly driver: Driver;
  readonly serverDb: ServerDb;
  readonly identity: Identity;
  readonly directory: Directory;
  readonly deployment: Deployment;
  readonly directoryHandle: string;
  readonly sessions: Sessions;
  /** The settings in effect, read each time. */
  readonly settings: () => Settings;
  readonly version: string;
  readonly levels: { readonly min: number; readonly max: number };
  readonly fetch: Fetch;
  readonly now: () => Date;
  readonly log: (message: string) => void;
}

function get(object: JsonObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLevels(value: unknown): { min: number; max: number } | undefined {
  return isObject(value) && Number.isSafeInteger(get(value, "min")) && Number.isSafeInteger(get(value, "max"))
    ? { min: get(value, "min") as number, max: get(value, "max") as number }
    : undefined;
}

function readApproval(value: unknown): Approval | null | undefined {
  if (value === null) return null;
  if (!isObject(value)) return undefined;
  const peer = get(value, "peer");
  const ticket = get(value, "ticket");
  if (
    typeof get(value, "deploymentId") !== "string" ||
    typeof get(value, "directoryDatabaseId") !== "string" ||
    !isObject(ticket) ||
    typeof get(value, "linkId") !== "string" ||
    typeof get(value, "token") !== "string" ||
    !isObject(peer) ||
    ["serverId", "name", "publicUrl", "publicKey"].some((key) => typeof get(peer, key) !== "string")
  ) {
    return undefined;
  }
  return value as unknown as Approval;
}

export function readJoinRequest(content: JsonObject): JoinRequest | undefined {
  const text = (key: string) => (typeof get(content, key) === "string" ? (get(content, key) as string) : undefined);
  const nullable = (key: string) => (get(content, key) === null ? null : text(key));
  const state = text("state");
  const record = {
    requestId: text("requestId"),
    serverId: text("serverId"),
    name: text("name"),
    publicUrl: text("publicUrl"),
    publicKey: text("publicKey"),
    version: text("version"),
    levels: readLevels(get(content, "levels")),
    address: text("address"),
    receivedAt: text("receivedAt"),
    expiresAt: text("expiresAt"),
    state: state === "pending" || state === "approved" || state === "refused" ? state : undefined,
    decidedBy: nullable("decidedBy"),
    decidedAt: nullable("decidedAt"),
    approval: readApproval(get(content, "approval")),
  };
  return Object.values(record).some((value) => value === undefined) ? undefined : (record as JoinRequest);
}

/** Checks a signed request's time and nonce. Throws PEER_UNAUTHENTICATED. */
class Nonces {
  readonly #seen = new Map<string, number>();

  check(at: unknown, nonce: unknown, now: number): void {
    if (typeof at !== "string" || !isIsoTime(at) || Math.abs(Date.parse(at) - now) > SIGNED_SKEW_MS) {
      throw new PeerError("PEER_UNAUTHENTICATED", "The request's time is missing or more than 5 minutes from this server's clock");
    }
    if (typeof nonce !== "string" || nonce.length < 16 || nonce.length > 64) {
      throw new PeerError("PEER_UNAUTHENTICATED", "The request has no nonce");
    }
    for (const [key, time] of this.#seen) {
      if (now - time > 2 * SIGNED_SKEW_MS) this.#seen.delete(key);
    }
    if (this.#seen.has(nonce)) {
      throw new PeerError("PEER_UNAUTHENTICATED", "The request was already used");
    }
    this.#seen.set(nonce, now);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class Peers {
  readonly #options: PeersOptions;
  readonly #driver: Driver;
  readonly #serverDb: ServerDb;
  readonly #directory: Directory;
  readonly #deployment: Deployment;
  readonly #log: (message: string) => void;
  readonly #now: () => Date;
  readonly #privateKey: string;
  readonly publicKey: string;
  readonly #failedTokens = new RateLimit();
  readonly #joinAttempts = new RateLimit();
  readonly #nonces = new Nonces();
  /** The last hello on each link for each database: batches need one in the last HELLO_VALID_MS. */
  readonly #hellos = new Map<string, number>();
  readonly #status = new Map<string, LinkStatus>();
  /** For links other servers run to this one: their last call, and the changes applied here in that round. */
  readonly #served = new Map<string, { lastAt: string; received: number }>();
  readonly #rounds = new Map<string, Promise<LinkStatus>>();
  #timer: NodeJS.Timeout | undefined;
  #closed = false;
  #after: Promise<void> = Promise.resolve();
  #afterAgain = false;
  #afterRunning = false;
  #removedLogged = false;

  constructor(options: PeersOptions) {
    this.#options = options;
    this.#driver = options.driver;
    this.#serverDb = options.serverDb;
    this.#directory = options.directory;
    this.#deployment = options.deployment;
    this.#log = options.log;
    this.#now = options.now;
    const key = options.serverDb.serverKey;
    if (key === undefined) throw new Error("The server has no key pair");
    this.#privateKey = key;
    this.publicKey = publicKeyOf(key);
  }

  get serverId(): string {
    return this.#options.identity.serverId;
  }

  get fingerprint(): string {
    return fingerprint(this.publicKey);
  }

  get #on() {
    return { handle: this.#options.directoryHandle, principal: SERVER_PRINCIPAL };
  }

  // -------------------------------------------------------------------------
  // Local records

  acceptedTokens(): AcceptedToken[] {
    return this.#serverDb.records("peerToken").flatMap((content) => readAcceptedToken(content) ?? []);
  }

  runLinks(): RunLink[] {
    return this.#serverDb.records("peerLink").flatMap((content) => readRunLink(content) ?? []);
  }

  joinRequests(): JoinRequest[] {
    return this.#serverDb.records("joinRequest").flatMap((content) => readJoinRequest(content) ?? []);
  }

  /** How the rounds of a link this server runs went, if it ran any since it started. */
  linkStatus(linkId: string): LinkStatus | undefined {
    return this.#status.get(linkId);
  }

  /** When the runner of a link to this server last called over it, and what this server applied in that round. */
  servedStatus(linkId: string): { lastAt: string; received: number } | undefined {
    return this.#served.get(linkId);
  }

  #servedCall(caller: PeerCaller, received: number, newRound = false): void {
    const before = newRound ? undefined : this.#served.get(caller.linkId);
    this.#served.set(caller.linkId, { lastAt: this.#now().toISOString(), received: (before?.received ?? 0) + received });
  }

  // -------------------------------------------------------------------------
  // As the server called

  /** The caller of a peer route, from its Authorization header. Throws PeerError. */
  async authenticate(header: string | undefined, address: string): Promise<PeerCaller> {
    const now = this.#now();
    const wait = this.#failedTokens.retryAfter(address, now.getTime());
    if (wait > 0) {
      throw new PeerError("RATE_LIMITED", "Too many failed token checks from this address; try again later", undefined, wait);
    }
    const fail = (code: "PEER_UNAUTHENTICATED" | "PEER_REVOKED", message: string): never => {
      this.#failedTokens.record(address, now.getTime());
      throw new PeerError(code, message);
    };
    const match = header === undefined ? null : /^Bearer\s+(\S+)\s*$/i.exec(header);
    const token = match?.[1];
    if (token === undefined) return fail("PEER_UNAUTHENTICATED", "A link token is needed: Authorization: Bearer <token>");
    const linkId = tokenLink(token);
    if (linkId === undefined) return fail("PEER_UNAUTHENTICATED", "That isn't a link token");
    const accepted = this.acceptedTokens().find((record) => record.linkId === linkId);
    if (accepted === undefined) {
      const link = this.#deployment.link(linkId);
      return fail(link !== undefined ? "PEER_REVOKED" : "PEER_UNAUTHENTICATED", link !== undefined ? "This link was revoked" : "This server knows no such link");
    }
    if (!accepts(accepted, token, now)) return fail("PEER_UNAUTHENTICATED", "The link token is wrong");
    const runner = this.#deployment.server(accepted.runner);
    if (runner?.removed !== null) return fail("PEER_REVOKED", "The server running this link was removed from the deployment");
    if (this.#deployment.self?.removed !== null && this.#deployment.self !== undefined) return fail("PEER_REVOKED", "This server was removed from the deployment");
    const caller = { serverId: accepted.runner, linkId };
    await this.called(caller);
    return caller;
  }

  /** This server's facts for a peer that holds a token. */
  status(): { serverId: string; deploymentId: string; version: string; levels: { min: number; max: number } } {
    return { serverId: this.serverId, deploymentId: this.#options.identity.deploymentId, version: this.#options.version, levels: { ...this.#options.levels } };
  }

  /** The handle of a database a peer may sync with this server. Only the directory in this release. */
  #syncable(databaseId: string): string {
    if (databaseId !== this.#options.identity.directoryDatabaseId) {
      throw new PeerError("NOT_FOUND", `This server doesn't sync database ${databaseId} with other servers`);
    }
    return this.#options.directoryHandle;
  }

  async #engine<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DriverError && error.code !== "INTERNAL") {
        throw new PeerError("SYNC_REFUSED", error.message, { code: error.code });
      }
      throw error;
    }
  }

  async hello(caller: PeerCaller, databaseId: string, hello: JsonObject): Promise<JsonObject> {
    const handle = this.#syncable(databaseId);
    await this.#engine(() => this.#driver.call("sync.checkPeer", { handle, principal: SERVER_PRINCIPAL, hello }));
    const ours = await this.#engine(() => this.#driver.call("sync.hello", { handle, principal: SERVER_PRINCIPAL }));
    this.#hellos.set(`${caller.linkId} ${databaseId}`, this.#now().getTime());
    this.#servedCall(caller, 0, true);
    return ours.hello;
  }

  #requireHello(caller: PeerCaller, databaseId: string): string {
    const handle = this.#syncable(databaseId);
    const at = this.#hellos.get(`${caller.linkId} ${databaseId}`);
    if (at === undefined || this.#now().getTime() - at > HELLO_VALID_MS) {
      throw new PeerError("SYNC_REFUSED", "Say hello for this database first", { code: "NO_HELLO" });
    }
    return handle;
  }

  async exportFor(caller: PeerCaller, databaseId: string, since: number, limit: number): Promise<JsonObject> {
    const handle = this.#requireHello(caller, databaseId);
    const { batch } = await this.#engine(() => exportFitting(async (tries) => (await this.#driver.call("sync.export", { handle, principal: SERVER_PRINCIPAL, since, limit: tries })).batch, limit));
    this.#servedCall(caller, 0);
    return batch;
  }

  async position(caller: PeerCaller, databaseId: string, sourceInstanceId: string): Promise<number> {
    const handle = this.#requireHello(caller, databaseId);
    return (await this.#engine(() => this.#driver.call("sync.position", { handle, principal: SERVER_PRINCIPAL, sourceInstanceId }))).since;
  }

  async apply(caller: PeerCaller, databaseId: string, batch: JsonObject): Promise<{ applied: number; skipped: number; toSeq: number; hasMore: boolean }> {
    const handle = this.#requireHello(caller, databaseId);
    const result = await this.#engine(() => this.#driver.call("sync.apply", { handle, principal: SERVER_PRINCIPAL, batch }));
    this.#servedCall(caller, result.applied);
    if (result.applied > 0) this.afterChange();
    return result;
  }

  /** Gives a server of the deployment a token for a link it runs to this server, on its signed request. */
  async grantToken(body: Signed<{ serverId?: unknown; peer?: unknown; at?: unknown; nonce?: unknown }>): Promise<{ linkId: string; token: string }> {
    const { payload } = body;
    const runner = typeof payload.serverId === "string" ? this.#deployment.server(payload.serverId) : undefined;
    if (runner === undefined || !verifyPayload(runner.publicKey, payload, body.signature)) {
      throw new PeerError("PEER_UNAUTHENTICATED", "The request isn't signed by a server of this deployment");
    }
    this.#nonces.check(payload.at, payload.nonce, this.#now().getTime());
    if (payload.peer !== this.serverId) throw new PeerError("PEER_UNAUTHENTICATED", "The request is for another server");
    if (runner.removed !== null) throw new PeerError("PEER_REVOKED", `${runner.name} was removed from the deployment`);
    if (runner.serverId === this.serverId) throw new PeerError("PEER_UNAUTHENTICATED", "A server can't link to itself");
    if (this.#deployment.self?.removed !== null) throw new PeerError("PEER_REVOKED", "This server was removed from the deployment");
    if (this.runLinks().some((link) => link.peer === runner.serverId)) {
      throw new PeerError("LINK_EXISTS", `This server runs a link to ${runner.name} already: one link per pair of servers`, { runner: this.serverId });
    }
    const existing = this.acceptedTokens().find((record) => record.runner === runner.serverId);
    const linkId = existing?.linkId ?? this.#deployment.linkBetween(runner.serverId, this.serverId)?.linkId ?? newLinkId();
    const token = newToken(linkId);
    const now = this.#now();
    await this.#serverDb.putRecord("peerToken", acceptedTokenContent({ linkId, runner: runner.serverId, hash: hashToken(token), issuedAt: now.toISOString(), previousHash: null, previousUntil: null }));
    await this.#deployment.changeLink(linkId, (current) => {
      const at = now.toISOString();
      if (current !== undefined && current.status === "active") return current;
      return current !== undefined
        ? { ...current, status: "active", statusAt: at, statusBy: runner.serverId, changedAt: at, changedOn: this.serverId }
        : { linkId, runner: runner.serverId, peer: this.serverId, createdAt: at, createdBy: runner.serverId, status: "active", statusAt: at, statusBy: runner.serverId, changedAt: at, changedOn: this.serverId };
    });
    this.#log(`Gave ${runner.name} (${runner.serverId}) a token for its link to this server (${linkId})`);
    return { linkId, token };
  }

  /** A new token for the caller's link; the old one works OLD_TOKEN_MS more. */
  async rotateToken(caller: PeerCaller): Promise<{ linkId: string; token: string }> {
    const accepted = this.acceptedTokens().find((record) => record.linkId === caller.linkId);
    if (accepted === undefined) throw new PeerError("PEER_REVOKED", "This link was revoked");
    const now = this.#now();
    const token = newToken(caller.linkId);
    await this.#serverDb.putRecord(
      "peerToken",
      acceptedTokenContent({
        ...accepted,
        hash: hashToken(token),
        issuedAt: now.toISOString(),
        previousHash: accepted.hash,
        previousUntil: new Date(now.getTime() + OLD_TOKEN_MS).toISOString(),
      }),
    );
    return { linkId: caller.linkId, token };
  }

  /** Revokes a link to this server: its runner's next call gets PEER_REVOKED. */
  async revoke(linkId: string, by: string): Promise<void> {
    const link = this.#deployment.link(linkId);
    if (link === undefined || link.peer !== this.serverId) {
      throw new PeerError("NOT_FOUND", "There is no link to this server with that ID");
    }
    await this.#serverDb.deleteRecord("peerToken", linkId);
    const at = this.#now().toISOString();
    await this.#deployment.changeLink(linkId, (current) => (current === undefined || current.status === "revoked" ? current : { ...current, status: "revoked", statusAt: at, statusBy: by, changedAt: at, changedOn: this.serverId }));
    this.#log(`Link ${linkId} from ${this.#deployment.server(link.runner)?.name ?? link.runner} revoked by ${by}`);
  }

  // -------------------------------------------------------------------------
  // Joins, as the server asked

  /** Takes a join request. Throws PeerError: RATE_LIMITED, PEER_UNAUTHENTICATED, JOIN_REFUSED. */
  async receiveJoin(body: Signed<Partial<Record<keyof JoinPayload, unknown>>>, address: string): Promise<{ requestId: string; expiresAt: string; fingerprint: string; serverId: string; name: string; publicUrl: string }> {
    const now = this.#now();
    const wait = this.#joinAttempts.retryAfter(address, now.getTime());
    if (wait > 0) throw new PeerError("RATE_LIMITED", "Too many join requests from this address; try again later", undefined, wait);
    this.#joinAttempts.record(address, now.getTime());
    const payload = body.payload;
    const levels = readLevels(payload.levels);
    if (
      typeof payload.serverId !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.publicUrl !== "string" ||
      typeof payload.publicKey !== "string" ||
      typeof payload.version !== "string" ||
      typeof payload.issuer !== "string" ||
      levels === undefined ||
      readPublicKey(payload.publicKey) === undefined ||
      !verifyPayload(payload.publicKey, payload, body.signature)
    ) {
      throw new PeerError("PEER_UNAUTHENTICATED", "The join request isn't signed with the key it carries");
    }
    this.#nonces.check(payload.at, payload.nonce, now.getTime());
    const refuse = (reason: string, why: string): never => {
      this.#log(`Join request from ${payload.name as string} (${payload.serverId as string}) at ${address} refused: ${why}`);
      throw new PeerError("JOIN_REFUSED", why, { reason });
    };
    const issuer = this.#options.settings().oidcIssuer;
    if (payload.issuer !== issuer) {
      refuse("issuer", `This deployment logs people in with ${issuer}, not ${payload.issuer}: set the joining server up with the same login provider`);
    }
    const known = this.#deployment.server(payload.serverId);
    if (known !== undefined) {
      refuse(known.removed === null ? "member" : "removed", known.removed === null ? "That server is already in this deployment" : "That server was removed from this deployment and can't join again: set it up anew");
    }
    if (this.#deployment.self?.removed !== null) refuse("removed", "This server was removed from its deployment");
    const level = (await this.#driver.call("database.info", { handle: this.#options.directoryHandle })).level;
    if (level < levels.min || level > levels.max) {
      refuse("level", `The directory is at database level ${level}, which the joining server's driver doesn't serve (levels ${levels.min} to ${levels.max}): ${level > levels.max ? "upgrade the joining server" : "upgrade this server"}`);
    }
    await this.#expireJoins(now);
    const requests = this.joinRequests();
    const same = requests.find((request) => request.state === "pending" && (request.serverId === payload.serverId || request.publicKey === payload.publicKey));
    const pending = requests.filter((request) => request.state === "pending" && request !== same).sort((a, b) => compareTimes(a.receivedAt, b.receivedAt));
    for (const old of pending.slice(0, Math.max(0, pending.length - (MAX_PENDING_JOINS - 1)))) {
      await this.#serverDb.deleteRecord("joinRequest", old.requestId);
      this.#log(`Join request from ${old.name} (${old.serverId}) expired: more than ${MAX_PENDING_JOINS} were waiting`);
    }
    const request: JoinRequest = {
      requestId: same?.requestId ?? randomUUID(),
      serverId: payload.serverId,
      name: payload.name,
      publicUrl: payload.publicUrl,
      publicKey: payload.publicKey,
      version: payload.version,
      levels,
      address,
      receivedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + JOIN_REQUEST_MS).toISOString(),
      state: "pending",
      decidedBy: null,
      decidedAt: null,
      approval: null,
    };
    await this.#serverDb.putRecord("joinRequest", request as unknown as JsonObject);
    if (same === undefined) {
      this.#log(`Join request from ${request.name} (${request.serverId}, ${request.publicUrl}) at ${address}, fingerprint ${fingerprint(request.publicKey)}: waiting for a server admin`);
    }
    const settings = this.#options.settings();
    return { requestId: request.requestId, expiresAt: request.expiresAt, fingerprint: this.fingerprint, serverId: this.serverId, name: settings.serverName, publicUrl: settings.publicUrl };
  }

  /** Where a join request stands, for the joining server's signed question. */
  async joinStatus(body: Signed<{ requestId?: unknown; serverId?: unknown; at?: unknown; nonce?: unknown }>): Promise<{ state: JoinRequestState; reason?: string; approval?: Approval }> {
    const now = this.#now();
    await this.#expireJoins(now);
    const { payload } = body;
    const request = typeof payload.requestId === "string" ? this.joinRequests().find((entry) => entry.requestId === payload.requestId) : undefined;
    if (request === undefined || request.serverId !== payload.serverId || !verifyPayload(request.publicKey, payload, body.signature)) {
      throw new PeerError("NOT_FOUND", "There is no such join request: it expired, or it was never made here");
    }
    this.#nonces.check(payload.at, payload.nonce, now.getTime());
    if (request.state === "approved" && request.approval !== null) return { state: "approved", approval: request.approval };
    if (request.state === "refused") return { state: "refused", reason: `Refused by ${this.#options.settings().serverName}` };
    return { state: "pending" };
  }

  async #expireJoins(now: Date): Promise<void> {
    for (const request of this.joinRequests()) {
      if (request.expiresAt <= now.toISOString()) {
        await this.#serverDb.deleteRecord("joinRequest", request.requestId);
        if (request.state === "pending") this.#log(`Join request from ${request.name} (${request.serverId}) expired: nobody decided in 24 hours`);
      }
    }
  }

  /** The join requests waiting for a decision. */
  async pendingJoins(): Promise<JoinRequest[]> {
    await this.#expireJoins(this.#now());
    return this.joinRequests()
      .filter((request) => request.state === "pending")
      .sort((a, b) => compareTimes(a.receivedAt, b.receivedAt));
  }

  /**
   * Approves a join: the server gets its record in the directory, a replica
   * of the directory (a ticket), and a token for its link to this server,
   * collected the next time it asks.
   */
  async approveJoin(requestId: string, by: string): Promise<JoinRequest> {
    const request = (await this.pendingJoins()).find((entry) => entry.requestId === requestId);
    if (request === undefined) throw new PeerError("NOT_FOUND", "There is no such join request waiting");
    if (this.#deployment.server(request.serverId) !== undefined) throw new PeerError("JOIN_REFUSED", "That server is already in this deployment, or was removed from it", { reason: "member" });
    if (this.#deployment.self?.removed !== null) throw new PeerError("SERVER_REMOVED", "This server was removed from its deployment");
    const now = this.#now();
    const at = now.toISOString();
    const { ticket } = await this.#driver.call("replicas.register", { ...this.#on, name: request.name });
    const instanceId = get(ticket, "instanceId");
    if (typeof instanceId !== "string") throw new Error("The engine's ticket has no instance ID");
    await this.#deployment.changeServer(request.serverId, () => ({
      serverId: request.serverId,
      name: request.name,
      nameAt: at,
      publicUrl: request.publicUrl,
      publicUrlAt: at,
      publicKey: request.publicKey,
      version: request.version,
      levels: request.levels,
      versionAt: at,
      joinedAt: at,
      approvedBy: by,
      approvedOn: this.serverId,
      directoryInstanceId: instanceId,
      removed: null,
      homes: {},
      changedAt: at,
      changedOn: this.serverId,
    }));
    const linkId = newLinkId();
    const token = newToken(linkId);
    await this.#serverDb.putRecord("peerToken", acceptedTokenContent({ linkId, runner: request.serverId, hash: hashToken(token), issuedAt: at, previousHash: null, previousUntil: null }));
    await this.#deployment.changeLink(linkId, () => ({
      linkId,
      runner: request.serverId,
      peer: this.serverId,
      createdAt: at,
      createdBy: by,
      status: "active",
      statusAt: at,
      statusBy: by,
      changedAt: at,
      changedOn: this.serverId,
    }));
    const settings = this.#options.settings();
    const approval: Approval = {
      deploymentId: this.#options.identity.deploymentId,
      directoryDatabaseId: this.#options.identity.directoryDatabaseId,
      ticket,
      linkId,
      token,
      peer: { serverId: this.serverId, name: settings.serverName, publicUrl: settings.publicUrl, publicKey: this.publicKey },
    };
    const approved: JoinRequest = { ...request, state: "approved", decidedBy: by, decidedAt: at, approval, expiresAt: new Date(now.getTime() + JOIN_REQUEST_MS).toISOString() };
    await this.#serverDb.putRecord("joinRequest", approved as unknown as JsonObject);
    this.#log(`Join of ${request.name} (${request.serverId}) approved by ${by}`);
    return approved;
  }

  async refuseJoin(requestId: string, by: string): Promise<JoinRequest> {
    const request = (await this.pendingJoins()).find((entry) => entry.requestId === requestId);
    if (request === undefined) throw new PeerError("NOT_FOUND", "There is no such join request waiting");
    const now = this.#now();
    const refused: JoinRequest = { ...request, state: "refused", decidedBy: by, decidedAt: now.toISOString(), expiresAt: new Date(now.getTime() + JOIN_REQUEST_MS).toISOString() };
    await this.#serverDb.putRecord("joinRequest", refused as unknown as JsonObject);
    this.#log(`Join of ${request.name} (${request.serverId}) refused by ${by}`);
    return refused;
  }

  /** Once a joined server has called with its token, its approval (with the token in it) isn't kept any longer. */
  async #forgetCollected(caller: PeerCaller): Promise<void> {
    for (const request of this.joinRequests()) {
      if (request.state === "approved" && request.approval?.linkId === caller.linkId) {
        await this.#serverDb.deleteRecord("joinRequest", request.requestId);
      }
    }
  }

  /** Called on every authenticated peer call. */
  async called(caller: PeerCaller): Promise<void> {
    if (this.joinRequests().some((request) => request.approval?.linkId === caller.linkId)) await this.#forgetCollected(caller);
  }

  // -------------------------------------------------------------------------
  // As the server that runs links

  #peerSync(link: RunLink, databaseId: string, tokenRef: { token: string }): PeerSync {
    const path = (what: string) => `/sync/${encodeURIComponent(databaseId)}/${what}`;
    const call = <T>(what: string, body: unknown) => callPeer<T>(this.#options.fetch, link.peerUrl, path(what), { body, token: tokenRef.token });
    return {
      hello: async (hello) => (await call<{ hello: JsonObject }>("hello", { hello })).hello,
      exportSince: async (since, limit) => (await call<{ batch: JsonObject }>("export", { since, limit })).batch,
      position: async (sourceInstanceId) => (await call<{ since: number }>("position", { sourceInstanceId })).since,
      apply: async (batch) => call<{ applied: number; skipped: number; hasMore: boolean }>("apply", { batch }),
    };
  }

  async #rotateIfDue(link: RunLink): Promise<RunLink> {
    const now = this.#now();
    if (now.getTime() - Date.parse(link.tokenIssuedAt) < ROTATE_AFTER_MS) return link;
    const fresh = await callPeer<{ linkId: string; token: string }>(this.#options.fetch, link.peerUrl, "/token/rotate", { body: {}, token: link.token });
    const rotated: RunLink = { ...link, token: fresh.token, tokenIssuedAt: now.toISOString() };
    await this.#serverDb.putRecord("peerLink", runLinkContent(rotated));
    this.#log(`New token for the link to ${this.#deployment.server(link.peer)?.name ?? link.peer}`);
    return rotated;
  }

  /** One round with the peer of a link this server runs: the directory. One at a time per link. */
  runRound(linkId: string): Promise<LinkStatus> {
    const running = this.#rounds.get(linkId);
    if (running !== undefined) return running;
    const round = this.#round(linkId).finally(() => this.#rounds.delete(linkId));
    this.#rounds.set(linkId, round);
    return round;
  }

  async #round(linkId: string): Promise<LinkStatus> {
    let link = this.runLinks().find((entry) => entry.linkId === linkId);
    if (link === undefined) throw new PeerError("NOT_FOUND", "This server runs no such link");
    const peerName = this.#deployment.server(link.peer)?.name ?? link.peer;
    const before = this.#status.get(linkId);
    const attempt = this.#now().toISOString();
    this.#status.set(linkId, { ...(before ?? this.#emptyStatus(link)), running: true });
    let result: RoundResult | undefined;
    let failure: LinkStatus["error"] = null;
    const started = Date.now();
    try {
      link = await this.#rotateIfDue(link);
      result = await syncRound(this.#driver, this.#options.directoryHandle, this.#peerSync(link, this.#options.identity.directoryDatabaseId, link));
    } catch (error) {
      if (error instanceof PeerCallError) {
        failure = { failure: error.failure, code: error.code ?? null, message: error.message };
      } else if (error instanceof DriverError) {
        failure = { failure: "engine", code: error.code, message: error.message };
      } else {
        failure = { failure: "fault", code: null, message: errorText(error) };
      }
    }
    const done = this.#now().toISOString();
    const reached = failure === null || failure.failure === "refused" || failure.failure === "revoked" || failure.failure === "engine";
    const status: LinkStatus = {
      linkId,
      peer: link.peer,
      lastAttemptAt: attempt,
      lastSuccessAt: failure === null ? done : (before?.lastSuccessAt ?? null),
      reachable: reached,
      since: before?.reachable === reached ? (before.since ?? attempt) : attempt,
      error: failure,
      received: result?.received ?? 0,
      sent: result?.sent ?? 0,
      running: false,
    };
    this.#status.set(linkId, status);
    if (before?.reachable !== reached && before?.reachable !== undefined && before.reachable !== null) {
      this.#log(reached ? `${peerName} can be reached again` : `${peerName} can't be reached: ${failure?.message ?? ""}`);
    }
    if (failure !== null && (failure.failure !== "unreachable" || before === undefined) && failure.message !== before?.error?.message) {
      this.#log(`Sync with ${peerName} failed: ${failure.message}`);
    }
    if (result !== undefined && (result.received > 0 || result.sent > 0)) {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      this.#log(`Synced with ${peerName}: the directory, ${result.received} ${result.received === 1 ? "change" : "changes"} in, ${result.sent} out, ${seconds} s`);
    }
    if (result !== undefined && result.received > 0) await this.afterChange();
    return status;
  }

  #emptyStatus(link: RunLink): LinkStatus {
    return { linkId: link.linkId, peer: link.peer, lastAttemptAt: null, lastSuccessAt: null, reachable: null, since: null, error: null, received: 0, sent: 0, running: false };
  }

  /** Runs a round now with a server this server runs a link to. */
  async syncNow(serverId: string): Promise<LinkStatus> {
    const link = this.runLinks().find((entry) => entry.peer === serverId);
    if (link === undefined) {
      const runner = this.#deployment.linkBetween(serverId, this.serverId);
      throw new PeerError("NOT_RUNNER", runner !== undefined ? "The link with that server is run by that server: use Sync now there" : "This server has no link with that server", {
        ...(runner !== undefined ? { runner: serverId } : {}),
      });
    }
    return this.runRound(link.linkId);
  }

  /** Asks a server for a token and starts running a link to it, then runs a first round. */
  async linkTo(serverId: string, address: string | undefined, by: string): Promise<LinkStatus> {
    const target = this.#deployment.server(serverId);
    if (target === undefined) throw new PeerError("NOT_FOUND", `There is no server ${serverId}`);
    if (target.removed !== null) throw new PeerError("SERVER_REMOVED", `${target.name} was removed from the deployment`);
    if (serverId === this.serverId) throw new PeerError("NOT_ALLOWED", "A server can't link to itself");
    if (this.#deployment.links().some((link) => link.runner === serverId && link.peer === this.serverId && link.status === "active")) {
      throw new PeerError("LINK_EXISTS", `${target.name} runs a link to this server already: the two sync over it. One link per pair of servers.`, { runner: serverId });
    }
    const url = address ?? target.publicUrl;
    let granted: { linkId: string; token: string };
    try {
      granted = await callPeer(this.#options.fetch, url, "/token", { body: signed(this.#privateKey, { serverId: this.serverId, peer: serverId }, this.#now()) });
    } catch (error) {
      throw this.#asPeerError(error, target.name);
    }
    const link: RunLink = { linkId: granted.linkId, peer: serverId, peerUrl: url, token: granted.token, tokenIssuedAt: this.#now().toISOString() };
    for (const old of this.runLinks().filter((entry) => entry.peer === serverId && entry.linkId !== link.linkId)) {
      await this.#serverDb.deleteRecord("peerLink", old.linkId);
      this.#status.delete(old.linkId);
    }
    await this.#serverDb.putRecord("peerLink", runLinkContent(link));
    this.#status.delete(link.linkId);
    this.#log(`Link to ${target.name} (${url}) set up by ${by}`);
    return this.runRound(link.linkId);
  }

  #asPeerError(error: unknown, name: string): PeerError {
    if (error instanceof PeerCallError) {
      if (error.failure === "unreachable") return new PeerError("PEER_UNREACHABLE", error.message);
      if (error.code === "LINK_EXISTS") return new PeerError("LINK_EXISTS", `${name} runs a link to this server already: one link per pair of servers`, error.details);
      return new PeerError("PEER_FAILED", `${name} refused: ${error.message}`, { ...(error.code === undefined ? {} : { code: error.code }), failure: error.failure });
    }
    return error instanceof PeerError ? error : new PeerError("PEER_FAILED", errorText(error));
  }

  /** Starts the rounds: every syncIntervalSeconds, each link this server runs, one after another. */
  start(): void {
    const tick = async () => {
      if (this.#closed) return;
      for (const link of this.runLinks()) {
        if (this.#closed) break;
        if (this.#deployment.server(link.peer)?.removed !== null && this.#deployment.server(link.peer) !== undefined) continue;
        await this.runRound(link.linkId).catch((error: unknown) => this.#log(`Sync round failed: ${errorText(error)}`));
      }
      if (!this.#closed) {
        this.#timer = setTimeout(() => void tick(), this.#options.settings().syncIntervalSeconds * 1000);
        this.#timer.unref();
      }
    };
    this.#timer = setTimeout(() => void tick(), 0);
    this.#timer.unref();
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#timer);
    await Promise.allSettled([...this.#rounds.values()]);
    await this.#after;
  }

  // -------------------------------------------------------------------------
  // Removing a server

  /**
   * Removes a server from the deployment, for good: it is marked removed in
   * the directory (so every server revokes its links and refuses it), its
   * replica of the directory is retired, and it can never join again.
   * Returns what it was the home of, for the offer to take those over.
   */
  async removeServer(serverId: string, by: string): Promise<{ server: ServerRecord; directoryHome: boolean }> {
    const target = this.#deployment.server(serverId);
    if (target === undefined) throw new PeerError("NOT_FOUND", `There is no server ${serverId}`);
    if (serverId === this.serverId) throw new PeerError("NOT_ALLOWED", "A server can't remove itself: remove it from another server");
    if (this.#deployment.self?.removed !== null) throw new PeerError("SERVER_REMOVED", "This server was removed from its deployment");
    if (target.removed !== null) {
      return { server: target, directoryHome: this.#deployment.deployment?.home.home === serverId };
    }
    try {
      await this.#driver.call("replicas.retire", { ...this.#on, instanceId: target.directoryInstanceId });
    } catch (error) {
      if (!(error instanceof DriverError && error.code === "NOT_FOUND")) throw error;
      this.#log(`${target.name}'s replica of the directory isn't known here yet; it is refused once its removal reaches the others`);
    }
    const at = this.#now().toISOString();
    const removed = await this.#deployment.changeServer(serverId, (current) =>
      current === undefined || current.removed !== null ? current : { ...current, removed: { at, by, on: this.serverId }, changedAt: at, changedOn: this.serverId },
    );
    await this.#dropRemoved();
    this.#log(`${target.name} (${serverId}) removed from the deployment by ${by}: its links are revoked and its replica of the directory retired`);
    return { server: removed ?? target, directoryHome: this.#deployment.deployment?.home.home === serverId };
  }

  /** Forgets the tokens and links of servers that were removed. */
  async #dropRemoved(): Promise<void> {
    const removed = (serverId: string) => this.#deployment.server(serverId)?.removed != null;
    for (const token of this.acceptedTokens()) {
      if (removed(token.runner)) await this.#serverDb.deleteRecord("peerToken", token.linkId);
    }
    for (const link of this.runLinks()) {
      if (removed(link.peer)) {
        await this.#serverDb.deleteRecord("peerLink", link.linkId);
        this.#status.delete(link.linkId);
      }
    }
  }

  // -------------------------------------------------------------------------
  // After the directory changed

  /**
   * Reads the directory again and runs the follow-ups. Calls that come while
   * it runs make it run once more afterwards. Resolves when that is done.
   */
  afterChange(): Promise<void> {
    if (this.#afterRunning) {
      this.#afterAgain = true;
      return this.#after;
    }
    this.#afterRunning = true;
    this.#after = (async () => {
      try {
        do {
          this.#afterAgain = false;
          await this.#followUps().catch((error: unknown) => this.#log(`After a sync: ${errorText(error)}`));
        } while (this.#afterAgain && !this.#closed);
      } finally {
        this.#afterRunning = false;
      }
    })();
    return this.#after;
  }

  async #followUps(): Promise<void> {
    const wasActive = new Set(this.#directory.index.all().filter((entry) => entry.person.status === "active").map((entry) => entry.person.personId));
    await this.#directory.reload();
    await this.#deployment.reload();
    for (const personId of wasActive) {
      const now = this.#directory.index.get(personId);
      if (now === undefined || now.person.status !== "active") {
        const ended = await this.#options.sessions.endFor(personId);
        if (ended > 0) this.#log(`Person ${personId} is ${now?.person.status ?? "gone"} (changed on another server); ${ended} ${ended === 1 ? "session" : "sessions"} ended`);
      }
    }
    await this.#dropRemoved();
    const self = this.#deployment.self;
    if (self?.removed != null) {
      if (!this.#removedLogged) this.#log(`This server was removed from the deployment on ${this.#deployment.server(self.removed.on)?.name ?? self.removed.on}: it no longer syncs`);
      this.#removedLogged = true;
      return;
    }
    await this.keepSelfUpToDate();
    const now = this.#now();
    await this.#deployment.acknowledgeHomes(now);
    const state = this.#deployment.directoryHome();
    const record = this.#deployment.deployment?.home;
    if (state?.kind === "pending" && state.waitingFor.length === 0 && record !== undefined) {
      const confirmed = await this.#deployment.confirmDirectoryHome(record.by, now, false);
      this.#log(`This server is the directory's home now: every other server acknowledged the takeover (generation ${confirmed.generation})`);
    }
    if (this.#deployment.isDirectoryHome) await this.housekeeping();
  }

  /** The directory home's housekeeping: resolves conflicts, merges two invitations of one email. */
  async housekeeping(): Promise<void> {
    const now = this.#now();
    const records = await this.#deployment.resolveConflicts();
    const people = await this.#directory.resolveConflicts(now);
    const merged = await this.#directory.mergeDuplicateInvitations(now);
    if (records + people > 0) this.#log(`Resolved ${records + people} directory ${records + people === 1 ? "conflict" : "conflicts"} as the directory's home`);
    for (const merge of merged) this.#log(`Merged two invitations of ${merge.email}: ${merge.removed} into ${merge.kept}`);
  }

  /** Writes this server's own record again when its name, address or version changed. */
  async keepSelfUpToDate(): Promise<void> {
    const settings = this.#options.settings();
    const at = this.#now().toISOString();
    const levels = this.#options.levels;
    await this.#deployment.changeServer(this.serverId, (current) => {
      if (current === undefined || current.removed !== null) return current;
      const name = current.name !== settings.serverName;
      const url = current.publicUrl !== settings.publicUrl;
      const version = current.version !== this.#options.version || current.levels.min !== levels.min || current.levels.max !== levels.max;
      const key = current.publicKey !== this.publicKey;
      if (!name && !url && !version && !key) return current;
      return {
        ...current,
        ...(name ? { name: settings.serverName, nameAt: at } : {}),
        ...(url ? { publicUrl: settings.publicUrl, publicUrlAt: at } : {}),
        ...(version ? { version: this.#options.version, levels: { ...levels }, versionAt: at } : {}),
        ...(key ? { publicKey: this.publicKey } : {}),
        changedAt: at,
        changedOn: this.serverId,
      };
    });
  }

  // -------------------------------------------------------------------------
  // The directory's home

  async moveDirectoryHome(to: string, by: string): Promise<void> {
    const record = await this.#wrap(() => this.#deployment.moveDirectoryHome(to, by, this.#now()));
    this.#log(`The directory's home moved to ${this.#deployment.server(to)?.name ?? to} by ${by} (generation ${record.generation}); this server stops its housekeeping`);
  }

  async takeOverDirectoryHome(by: string): Promise<void> {
    const before = this.#deployment.deployment?.home.home;
    const record = await this.#wrap(() => this.#deployment.takeOverDirectoryHome(by, this.#now()));
    this.#log(`Took over the directory's home from removed server ${(before === undefined ? undefined : this.#deployment.server(before)?.name) ?? before} by ${by} (generation ${record.generation}): pending until every other server acknowledges it`);
    await this.afterChange();
  }

  async confirmDirectoryHomeNow(by: string): Promise<void> {
    const state = this.#deployment.directoryHome();
    const record = await this.#wrap(() => this.#deployment.confirmDirectoryHome(by, this.#now(), true));
    const waiting = state?.kind === "pending" ? state.waitingFor.map((server) => this.#deployment.server(server)?.name ?? server) : [];
    this.#log(`${by} made this server the directory's home without waiting (generation ${record.generation})${waiting.length > 0 ? `; it had not been acknowledged by ${waiting.join(", ")}` : ""}`);
    await this.afterChange();
  }

  async #wrap<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DeploymentError) throw new PeerError(error.code, error.message);
      throw error;
    }
  }

  /** The directory's home record, merged, and where this server stands with it. */
  directoryHome() {
    return { record: this.#deployment.deployment?.home, state: this.#deployment.directoryHome(), mark: this.#deployment.self?.homes[DIRECTORY_HOME] };
  }
}
