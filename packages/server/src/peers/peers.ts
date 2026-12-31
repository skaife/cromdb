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
// Writes held: after a start, the directory takes no changes people make
// (invitations, admissions, disabling) until a hello with another server of
// the deployment succeeds (either way over a link), so a replica that went back
// is found before it writes over what the others have. A database takes
// changes from the first moment: its bookmark shows whether its file went
// back (bookmarks.ts). Only one whose bookmark is gone is held as the
// directory is, when another server holds it. A server admin may take writes
// at once, which is logged.
//
// Before a database's changes leave for another server, its bookmark is
// kept, so no server holds a change of it that the bookmark doesn't cover.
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
import type { Bookmarks } from "../bookmarks.js";
import type { Databases, OpenDatabase, TicketTaken } from "../databases.js";
import { Deployment, DeploymentError, newLinkId } from "../directory/deployment.js";
import { SERVER_PRINCIPAL, type Directory } from "../directory/directory.js";
import { DIRECTORY_HOME, type CatalogRecord, type ServerRecord } from "../directory/servers.js";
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
/** The longest wait between rounds of a link whose rounds keep failing. */
export const BACKOFF_MAX_MS = 15 * 60 * 1000;
/** How often the timer looks for a link that is due, at most: a new sync interval takes effect within this. */
export const TICK_MAX_MS = 10 * 1000;
/** A database's last sync in is written down again only when the one written is older than this. */
const SEEN_WRITE_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long after a round the link's next one is due: the sync interval,
 * or after failures 1, 2, 4 ... minutes up to 15, never sooner than the
 * interval.
 */
export function nextRoundMs(failures: number, intervalSeconds: number): number {
  const interval = intervalSeconds * 1000;
  if (failures === 0) return interval;
  return Math.max(interval, Math.min(60_000 * 2 ** Math.min(failures - 1, 20), BACKOFF_MAX_MS));
}

/** Seconds to wait before trying a change again while writes are held. */
export const HELD_RETRY_SECONDS = 10;

/** A database, or the directory, whose writes wait for a first hello since this server started. */
export interface HeldWrites {
  readonly databaseId: string;
  readonly name: string;
  readonly directory: boolean;
  /** The servers that hold it, any of which a hello may come from or go to. */
  readonly holders: readonly string[];
}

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
  /** Each database both servers hold, as the last round left it. */
  readonly databases: readonly DatabaseRound[];
  /** Rounds failed in a row: each waits longer before the next (nextRoundMs). */
  readonly failures: number;
  /** When the timer runs the next round. */
  readonly nextAt: string | null;
}

/** How the last round went for one database. */
export interface DatabaseRound {
  readonly databaseId: string;
  readonly error: { readonly failure: string; readonly code: string | null; readonly message: string } | null;
  readonly received: number;
  readonly sent: number;
}

/** A ticket this server made for another server, kept until that server collects it. */
interface OutgoingTicket {
  readonly ticketId: string;
  readonly databaseId: string;
  readonly target: string;
  readonly ticket: JsonObject;
  readonly createdAt: string;
}

/** How a ticket reached the server it was for. */
export type Delivery = "delivered" | "collect";

/** A new replica this server asked for from a server that runs a link to it, waiting for that server's next round. */
interface ReplicaWanted {
  readonly databaseId: string;
  /** This server's replica that the new one replaces: the giving server retires it. */
  readonly replaces: string;
  /** The server asked, which runs a link to this one. */
  readonly from: string;
  readonly requestedAt: string;
  readonly by: string;
  /** The replica that joined with a ticket that came without its giver's hello: whether it was too old shows in the first sync. Until then the wait goes on. */
  readonly joined?: string;
  /** It was: an empty replica is wanted now, without asking anyone again. */
  readonly empty?: true;
  /** The server asked has seen it: if it comes round again without having delivered, it can't, and another is asked. */
  readonly offered?: true;
}

/** How a new replica came: made now, or waiting for the giving server's next round with this one. */
export interface NewReplica {
  readonly from: string;
  readonly fromName: string;
  readonly delivery: "now" | "waiting";
  /** Made now: whether this server's replica joined the others with what it holds. If not, it was too old for that, or can't be told apart: an empty replica took its place. */
  readonly joined: boolean;
  /** Where the old file is kept, for Recover, when an empty replica took its place now. */
  readonly replaced: string | null;
}

/** A ticket, with the hello of the server that gives it. */
interface TicketGiven {
  readonly ticket: JsonObject;
  readonly hello: JsonObject;
}

/** The same as it arrives: servers up to 0.7.1 send no hello. */
interface TicketTakenFrom {
  readonly ticket: JsonObject;
  readonly hello?: JsonObject | undefined;
}

export interface PeersOptions {
  readonly driver: Driver;
  readonly serverDb: ServerDb;
  readonly identity: Identity;
  readonly directory: Directory;
  readonly deployment: Deployment;
  readonly directoryHandle: string;
  /** The databases this server holds. */
  readonly databases: Databases;
  /** The databases' bookmarks, kept before anything of theirs is sent. */
  readonly bookmarks: Bookmarks;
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

/** A database a removed server was the home of. */
export interface HomeOffer {
  readonly databaseId: string;
  readonly name: string;
  readonly heldHere: boolean;
  /** The remaining servers that hold it. */
  readonly holders: readonly string[];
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
  /** Databases (the directory by its database ID) whose writes wait for a first hello since this start. */
  readonly #held = new Set<string>();
  /** Another server found, in the last round with it, that this server's directory went back. */
  #directoryRefused = false;
  /** When each link's last round ended, for the timer. */
  readonly #roundEnded = new Map<string, number>();
  /** When this server last took a peer's changes of each database (a round's pull, or a peer's push), as written down. */
  readonly #seen = new Map<string, { at: number; written: number }>();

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
    for (const record of options.serverDb.records("syncSeen")) {
      const databaseId = record["databaseId"];
      const at = typeof record["lastInAt"] === "string" ? Date.parse(record["lastInAt"]) : Number.NaN;
      if (typeof databaseId === "string" && Number.isFinite(at)) this.#seen.set(databaseId, { at, written: at });
    }
  }

  get serverId(): string {
    return this.#options.identity.serverId;
  }

  /** The directory's database ID, which names it among held writes. */
  get directoryDatabaseId(): string {
    return this.#options.identity.directoryDatabaseId;
  }

  /** Whether another server found that this server's replica of the directory went back: nothing syncs with it until this server is set up anew. */
  async directoryWentBack(): Promise<boolean> {
    return this.#directoryRefused || (await this.#driver.call("sync.state", this.#on)).rewound;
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
    if (databaseId === this.#options.identity.directoryDatabaseId) return this.#options.directoryHandle;
    const state = this.#options.databases.get(databaseId);
    if (state === undefined || state.status !== "open") {
      throw new PeerError("NOT_FOUND", `This server doesn't hold database ${databaseId}`);
    }
    return state.handle;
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
    await this.#introduce(databaseId, handle, caller.serverId, hello);
    try {
      await this.#driver.call("sync.checkPeer", { handle, principal: SERVER_PRINCIPAL, hello });
    } catch (error) {
      if (!(error instanceof DriverError) || error.code !== "REWIND_DETECTED") return await this.#engine(() => Promise.reject(error as Error));
      // The caller's replica went back, unless this one did (then it has no
      // hello). Ours goes with the refusal: it shows the caller's replica how
      // far it once was, so that replica can mark itself.
      const proof = await this.#driver.call("sync.hello", { handle, principal: SERVER_PRINCIPAL }).catch(() => undefined);
      throw new PeerError("SYNC_REFUSED", error.message, { code: error.code, ...(proof === undefined ? {} : { hello: proof.hello }) });
    }
    const ours = await this.#engine(() => this.#driver.call("sync.hello", { handle, principal: SERVER_PRINCIPAL }));
    await this.#keepBookmark(databaseId);
    this.#hellos.set(`${caller.linkId} ${databaseId}`, this.#now().getTime());
    this.#servedCall(caller, 0, true);
    await this.#greeted(databaseId, caller.serverId);
    return ours.hello;
  }

  /**
   * A server's replica that got a new identity from a third server is one this
   * server's replica hasn't heard of, and never would if that server is its only
   * link. The directory, which every server shares, says whose replica it is:
   * then its registration is taken in, if another replica active here wrote
   * it. Not for a server that was removed, or an identity that was removed
   * from one: that server may not have heard of it yet. What goes wrong shows
   * in the check of the hello that follows.
   */
  async #introduce(databaseId: string, handle: string, serverId: string, hello: JsonObject): Promise<void> {
    const instanceId = Object.hasOwn(hello, "instanceId") ? hello["instanceId"] : undefined;
    const server = this.#deployment.server(serverId);
    if (typeof instanceId !== "string" || server === undefined || server.removed !== null || server.holds[databaseId] !== instanceId) return;
    if (Object.hasOwn(this.#deployment.catalogEntry(databaseId)?.retired ?? {}, instanceId)) return;
    const { introduced } = await this.#driver.call("sync.introduce", { handle, principal: SERVER_PRINCIPAL, hello }).catch(() => ({ introduced: false }));
    if (introduced) this.#log(`Database ${databaseId}: ${this.#deployment.server(serverId)?.name ?? serverId}'s replica has a new identity, ${instanceId}, which the deployment's directory confirms`);
  }

  /** Before anything of a database leaves for another server. What goes wrong is logged, and shown on the Status page; the sync goes on. */
  async #keepBookmark(databaseId: string): Promise<void> {
    if (databaseId !== this.directoryDatabaseId) await this.#options.bookmarks.save(databaseId);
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
    await this.#keepBookmark(databaseId);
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
    await this.#sawIn(databaseId);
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
      holds: {},
      holdsAt: at,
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
  // Writes held until the first hello

  /**
   * Holds the writes of the directory, and of each database whose bookmark is
   * gone and that another remaining server holds; one nobody else holds is
   * taken as it is. Called once, at start.
   */
  async holdWrites(): Promise<void> {
    const others = (holders: readonly ServerRecord[]) => holders.some((server) => server.serverId !== this.serverId);
    const removed = this.#deployment.self?.removed != null;
    for (const databaseId of [...this.#options.databases.unsure]) {
      if (!removed && others(this.#deployment.holders(databaseId))) this.#held.add(databaseId);
      else await this.#options.databases.takeAsIs(databaseId, true);
    }
    if (removed) return;
    if (others(this.#deployment.remaining())) this.#held.add(this.#options.identity.directoryDatabaseId);
    const held = this.heldWrites();
    if (held.length > 0) this.#log(`Changes wait until this server reaches another server that holds them: ${held.map((entry) => (entry.directory ? "the directory" : JSON.stringify(entry.name))).join(", ")}`);
  }

  /** Whether changes to this database (or the directory, by its database ID) wait for a first hello. */
  writesHeld(databaseId: string): boolean {
    return this.#held.has(databaseId);
  }

  /** What waits for a first hello now. */
  heldWrites(): HeldWrites[] {
    const directoryId = this.#options.identity.directoryDatabaseId;
    return [...this.#held].map((databaseId) =>
      databaseId === directoryId
        ? { databaseId, name: "Directory", directory: true, holders: this.#deployment.remaining().flatMap((server) => (server.serverId === this.serverId ? [] : [server.serverId])) }
        : {
            databaseId,
            name: this.#options.databases.get(databaseId)?.record.name ?? databaseId,
            directory: false,
            holders: this.#deployment.holders(databaseId).flatMap((server) => (server.serverId === this.serverId ? [] : [server.serverId])),
          },
    );
  }

  /** Refuses a change while the database's writes are held: 503 SYNC_PENDING. */
  requireWrites(databaseId: string): void {
    if (!this.#held.has(databaseId)) return;
    const directory = databaseId === this.#options.identity.directoryDatabaseId;
    throw new PeerError(
      "SYNC_PENDING",
      directory
        ? "Waiting to reach another server of the deployment: changes to people and invitations wait until this server has synced the directory with one since it started"
        : "This server can't tell whether its replica of this database is the latest: changes wait until it has synced with another server that holds it",
      { databaseId, directory },
      HELD_RETRY_SECONDS,
    );
  }

  async #greeted(databaseId: string, serverId: string): Promise<void> {
    if (!this.#held.delete(databaseId)) return;
    await this.#options.databases.takeAsIs(databaseId);
    const what = databaseId === this.#options.identity.directoryDatabaseId ? "the directory" : `database ${JSON.stringify(this.#options.databases.get(databaseId)?.record.name ?? databaseId)}`;
    this.#log(`Changes to ${what} are taken again: it synced with ${this.#deployment.server(serverId)?.name ?? serverId}`);
  }

  /** A server admin takes writes now, before a first hello: one database (or the directory), or all. Logged. Returns what was released. */
  async takeWrites(databaseId: string | undefined, by: string): Promise<HeldWrites[]> {
    const released = this.heldWrites().filter((entry) => databaseId === undefined || entry.databaseId === databaseId);
    if (databaseId !== undefined && released.length === 0) throw new PeerError("NOT_FOUND", "Changes to that database aren't waiting");
    for (const entry of released) {
      this.#held.delete(entry.databaseId);
      await this.#options.databases.takeAsIs(entry.databaseId);
      this.#log(`Changes to ${entry.directory ? "the directory" : `database ${JSON.stringify(entry.name)}`} taken now by ${by}, before this server reached another that holds it`);
    }
    return released;
  }

  // -------------------------------------------------------------------------
  // As the server that runs links

  #peerSync(link: RunLink, databaseId: string, tokenRef: { token: string }): PeerSync {
    const path = (what: string) => `/sync/${encodeURIComponent(databaseId)}/${what}`;
    const call = <T>(what: string, body: unknown) => callPeer<T>(this.#options.fetch, link.peerUrl, path(what), { body, token: tokenRef.token });
    return {
      hello: async (hello) => {
        await this.#keepBookmark(databaseId);
        const theirs = (await call<{ hello: JsonObject }>("hello", { hello })).hello;
        const state = this.#options.databases.get(databaseId);
        if (state?.status === "open") await this.#introduce(databaseId, state.handle, link.peer, theirs);
        return theirs;
      },
      greeted: () => this.#greeted(databaseId, link.peer),
      exportSince: async (since, limit) => (await call<{ batch: JsonObject }>("export", { since, limit })).batch,
      position: async (sourceInstanceId) => (await call<{ since: number }>("position", { sourceInstanceId })).since,
      apply: async (batch) => {
        await this.#keepBookmark(databaseId);
        return call<{ applied: number; skipped: number; hasMore: boolean }>("apply", { batch });
      },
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
    let databases: DatabaseRound[] = before?.databases === undefined ? [] : [...before.databases];
    let failure: LinkStatus["error"] = null;
    const started = Date.now();
    try {
      link = await this.#rotateIfDue(link);
      result = await syncRound(this.#driver, this.#options.directoryHandle, this.#peerSync(link, this.#options.identity.directoryDatabaseId, link));
      this.#directoryRefused = false;
      if (result.received > 0) await this.afterChange();
      await this.#collectTickets(link);
      databases = await this.#databaseRounds(link);
    } catch (error) {
      // The hello that comes along says it is this server's replica that went
      // back (see hello): the directory's isn't marked, only shown.
      if (result === undefined && error instanceof PeerCallError && error.details?.["code"] === "REWIND_DETECTED" && isObject(error.details["hello"])) this.#directoryRefused = true;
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
      received: (result?.received ?? 0) + databases.reduce((sum, entry) => sum + entry.received, 0),
      sent: (result?.sent ?? 0) + databases.reduce((sum, entry) => sum + entry.sent, 0),
      running: false,
      databases,
      failures: failure === null ? 0 : (before?.failures ?? 0) + 1,
      nextAt: null,
    };
    const ended = this.#now().getTime();
    this.#roundEnded.set(linkId, ended);
    const scheduled: LinkStatus = { ...status, nextAt: new Date(ended + nextRoundMs(status.failures, this.#options.settings().syncIntervalSeconds)).toISOString() };
    this.#status.set(linkId, scheduled);
    for (const entry of databases) {
      const old = before?.databases.find((item) => item.databaseId === entry.databaseId);
      if (entry.error !== null && entry.error.message !== old?.error?.message) {
        this.#log(`Sync of database ${JSON.stringify(this.#deployment.catalogEntry(entry.databaseId)?.name ?? entry.databaseId)} with ${peerName} failed: ${entry.error.message}`);
      }
    }
    if (before?.reachable !== reached && before?.reachable !== undefined && before.reachable !== null) {
      this.#log(reached ? `${peerName} can be reached again` : `${peerName} can't be reached: ${failure?.message ?? ""}`);
    }
    if (failure !== null && (failure.failure !== "unreachable" || before === undefined) && failure.message !== before?.error?.message) {
      this.#log(`Sync with ${peerName} failed: ${failure.message}`);
    }
    if (result !== undefined && (status.received > 0 || status.sent > 0)) {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const what = databases.length === 0 ? "the directory" : `the directory and ${databases.length} ${databases.length === 1 ? "database" : "databases"}`;
      this.#log(`Synced with ${peerName}: ${what}, ${status.received} ${status.received === 1 ? "change" : "changes"} in, ${status.sent} out, ${seconds} s`);
    }
    if (databases.some((entry) => entry.received > 0)) await this.afterChange();
    return scheduled;
  }

  /** The databases this server and a peer both hold, open here. */
  #shared(peer: string): OpenDatabase[] {
    const holds = this.#deployment.server(peer)?.holds ?? {};
    return this.#options.databases.list().flatMap((state) => (state.status === "open" && Object.hasOwn(holds, state.record.databaseId) ? [state] : []));
  }

  /** A round of each database both hold. A database's failure stops only that database. */
  async #databaseRounds(link: RunLink): Promise<DatabaseRound[]> {
    const results: DatabaseRound[] = [];
    for (const state of this.#shared(link.peer)) {
      const { databaseId } = state.record;
      try {
        const round = await syncRound(this.#driver, state.handle, this.#peerSync(link, databaseId, link));
        await this.#sawIn(databaseId);
        results.push({ databaseId, error: null, received: round.received, sent: round.sent });
      } catch (error) {
        if (error instanceof PeerCallError && error.details?.["code"] === "REWIND_DETECTED" && isObject(error.details["hello"])) await this.#markWentBack(state, link.peer, error.details["hello"]);
        if (error instanceof PeerCallError && (error.failure === "unreachable" || error.failure === "revoked" || error.failure === "tooLarge")) throw error;
        const failure =
          error instanceof PeerCallError
            ? { failure: error.failure, code: (error.details?.["code"] as string | undefined) ?? error.code ?? null, message: error.message }
            : error instanceof DriverError
              ? { failure: "engine", code: error.code, message: error.message }
              : { failure: "fault", code: null, message: errorText(error) };
        results.push({ databaseId, error: failure, received: 0, sent: 0 });
      }
    }
    return results;
  }

  /**
   * Another server refused this one's replica of a database as gone back, and
   * sent its hello along: held against this replica, it shows the engine here
   * the same, which marks the replica, so this server shows it too.
   */
  async #markWentBack(state: OpenDatabase, peer: string, hello: JsonObject): Promise<void> {
    const on = { handle: state.handle, principal: SERVER_PRINCIPAL };
    await this.#driver.call("sync.checkPeer", { ...on, hello }).catch(() => undefined);
    if ((await this.#driver.call("sync.state", on).catch(() => undefined))?.rewound === true) {
      this.#log(`Database ${JSON.stringify(state.record.name)} went back: ${this.#deployment.server(peer)?.name ?? peer} holds changes of this server's replica that its file no longer has. It takes no changes until it gets a new replica`);
    }
  }

  #emptyStatus(link: RunLink): LinkStatus {
    return { linkId: link.linkId, peer: link.peer, lastAttemptAt: null, lastSuccessAt: null, reachable: null, since: null, error: null, received: 0, sent: 0, running: false, databases: [], failures: 0, nextAt: null };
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
      // Its own words: they say what to do first.
      if (error.details?.["oldFile"] === true) return new PeerError("NOT_ALLOWED", error.message, { oldFile: true });
      return new PeerError("PEER_FAILED", `${name} refused: ${error.message}`, { ...(error.code === undefined ? {} : { code: error.code }), failure: error.failure });
    }
    return error instanceof PeerError ? error : new PeerError("PEER_FAILED", errorText(error));
  }

  /** When a link's next round is due: at once before its first, else after nextRoundMs from the end of its last. */
  #dueAt(linkId: string): number {
    const ended = this.#roundEnded.get(linkId);
    if (ended === undefined) return 0;
    return ended + nextRoundMs(this.#status.get(linkId)?.failures ?? 0, this.#options.settings().syncIntervalSeconds);
  }

  /**
   * Starts the rounds: each link this server runs, one after another, when
   * it is due (every syncIntervalSeconds, or later after failures). Sync now
   * runs a round at once, also while a link waits after failures.
   */
  start(): void {
    const tick = async () => {
      if (this.#closed) return;
      for (const link of this.runLinks()) {
        if (this.#closed) break;
        if (this.#deployment.server(link.peer)?.removed !== null && this.#deployment.server(link.peer) !== undefined) continue;
        if (this.#dueAt(link.linkId) > this.#now().getTime()) continue;
        await this.runRound(link.linkId).catch((error: unknown) => this.#log(`Sync round failed: ${errorText(error)}`));
      }
      if (!this.#closed) {
        const now = this.#now().getTime();
        const next = Math.min(...this.runLinks().map((link) => this.#dueAt(link.linkId)), now + TICK_MAX_MS);
        this.#timer = setTimeout(() => void tick(), Math.max(1000, Math.min(next - now, TICK_MAX_MS)));
        this.#timer.unref();
      }
    };
    this.#timer = setTimeout(() => void tick(), 0);
    this.#timer.unref();
  }

  // -------------------------------------------------------------------------
  // Days left before a replica goes stale

  /** Notes that this server took a peer's changes of a database now; written down at most hourly. */
  async #sawIn(databaseId: string): Promise<void> {
    if (databaseId === this.#options.identity.directoryDatabaseId) return;
    const now = this.#now().getTime();
    const before = this.#seen.get(databaseId);
    const written = before !== undefined && now - before.written < SEEN_WRITE_MS ? before.written : now;
    this.#seen.set(databaseId, { at: now, written });
    await this.#options.databases.syncedIn(databaseId);
    if (written === now) await this.#serverDb.putRecord("syncSeen", { databaseId, lastInAt: new Date(now).toISOString() }, { "/lastInAt": "datetime" });
  }

  /**
   * When this server last took a peer's changes of a database. A database
   * shared with no record yet counts from the first time it is asked about,
   * which is written down.
   */
  async lastIn(databaseId: string): Promise<number> {
    const seen = this.#seen.get(databaseId);
    if (seen !== undefined) return seen.at;
    await this.#sawIn(databaseId);
    return this.#seen.get(databaseId)?.at ?? this.#now().getTime();
  }

  /**
   * Days left before this server's replica of a database may go stale: its
   * purgeAfterDays less the whole days since it last took a peer's changes.
   * Undefined when the replica isn't open.
   */
  async daysLeft(databaseId: string): Promise<number | undefined> {
    const state = this.#options.databases.get(databaseId);
    if (state?.status !== "open") return undefined;
    const { settings } = await this.#driver.call("settings.get", { handle: state.handle, principal: SERVER_PRINCIPAL });
    const days = Math.floor((this.#now().getTime() - (await this.lastIn(databaseId))) / DAY_MS);
    return settings.purgeAfterDays - days;
  }

  /** The fewest days left among the databases this server and another both hold, and which database that is. */
  async fewestDaysLeft(serverId: string): Promise<{ days: number; databaseId: string; name: string } | null> {
    let fewest: { days: number; databaseId: string; name: string } | null = null;
    for (const state of this.#shared(serverId)) {
      const days = await this.daysLeft(state.record.databaseId);
      if (days !== undefined && (fewest === null || days < fewest.days)) fewest = { days, databaseId: state.record.databaseId, name: state.record.name };
    }
    return fewest;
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
  async removeServer(serverId: string, by: string): Promise<{ server: ServerRecord; directoryHome: boolean; databases: HomeOffer[] }> {
    const target = this.#deployment.server(serverId);
    if (target === undefined) throw new PeerError("NOT_FOUND", `There is no server ${serverId}`);
    if (serverId === this.serverId) throw new PeerError("NOT_ALLOWED", "A server can't remove itself: remove it from another server");
    if (this.#deployment.self?.removed !== null) throw new PeerError("SERVER_REMOVED", "This server was removed from its deployment");
    if (target.removed !== null) {
      return { server: target, directoryHome: this.#deployment.deployment?.home.home === serverId, databases: this.#homesOf(serverId) };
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
    const retired = await this.#retireRemoved();
    this.#log(
      `${target.name} (${serverId}) removed from the deployment by ${by}: its links are revoked and its replica of the directory retired${retired > 0 ? `, and its replicas of ${retired} ${retired === 1 ? "database" : "databases"} held here` : ""}`,
    );
    return { server: removed ?? target, directoryHome: this.#deployment.deployment?.home.home === serverId, databases: this.#homesOf(serverId) };
  }

  /** The databases a server is the home of, for the offer to take them over. */
  #homesOf(serverId: string): HomeOffer[] {
    return this.#deployment
      .catalog()
      .filter((entry) => entry.home.home === serverId)
      .map((entry) => ({
        databaseId: entry.databaseId,
        name: entry.name,
        heldHere: this.#options.databases.get(entry.databaseId)?.status === "open",
        holders: this.#deployment.holders(entry.databaseId).map((server) => server.serverId),
      }));
  }

  /** Retires the replicas removed servers hold of the databases held here. Returns how many databases it retired one in. */
  async #retireRemoved(): Promise<number> {
    let count = 0;
    const removed = this.#deployment.servers().filter((server) => server.removed !== null);
    for (const state of this.#options.databases.list()) {
      if (state.status !== "open") continue;
      const on = { handle: state.handle, principal: SERVER_PRINCIPAL };
      let replicas;
      try {
        ({ replicas } = await this.#driver.call("replicas.list", on));
      } catch {
        continue;
      }
      for (const server of removed) {
        const instanceId = server.holds[state.record.databaseId];
        const replica = replicas.find((entry) => entry.instanceId === instanceId);
        if (instanceId === undefined || replica === undefined || replica.status === "retired") continue;
        try {
          await this.#driver.call("replicas.retire", { ...on, instanceId });
          count++;
        } catch (error) {
          this.#log(`Retiring ${server.name}'s replica of database ${JSON.stringify(state.record.name)} failed: ${errorText(error)}`);
        }
      }
    }
    return count;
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
    await this.#reconcileDatabases();
    await this.#retireRemoved();
    const now = this.#now();
    await this.#deployment.acknowledgeHomes(now);
    for (const key of [DIRECTORY_HOME, ...Object.keys(this.#deployment.self?.holds ?? {})]) {
      const state = this.#deployment.homeOf(key);
      const record = this.#deployment.homeRecord(key);
      if (state?.kind === "pending" && state.waitingFor.length === 0 && record !== undefined) {
        const confirmed = await this.#deployment.confirmHome(key, record.by, now, false);
        this.#log(`This server is ${this.#homeName(key)} now: every other server acknowledged the takeover (generation ${confirmed.generation})`);
      }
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

  #what(key: string): string {
    return key === DIRECTORY_HOME ? "the directory" : `database ${JSON.stringify(this.#deployment.catalogEntry(key)?.name ?? key)}`;
  }

  /** "the directory's home", or "the home of database "Notes"". */
  #homeName(key: string): string {
    return key === DIRECTORY_HOME ? "the directory's home" : `the home of ${this.#what(key)}`;
  }

  async moveHome(key: string, to: string, by: string): Promise<void> {
    const record = await this.#wrap(() => this.#deployment.moveHome(key, to, by, this.#now()));
    this.#log(`${this.#homeName(key).replace(/^t/, "T")} moved to ${this.#deployment.server(to)?.name ?? to} by ${by} (generation ${record.generation}); this server stops acting as its home`);
  }

  async takeOverHome(key: string, by: string): Promise<void> {
    const before = this.#deployment.homeRecord(key)?.home;
    const record = await this.#wrap(() => this.#deployment.takeOverHome(key, by, this.#now()));
    this.#log(
      `Took over ${this.#homeName(key)} from removed server ${(before === undefined ? undefined : this.#deployment.server(before)?.name) ?? before} by ${by} (generation ${record.generation}): pending until every other server acknowledges it`,
    );
    await this.afterChange();
  }

  async confirmHomeNow(key: string, by: string): Promise<void> {
    const state = this.#deployment.homeOf(key);
    const record = await this.#wrap(() => this.#deployment.confirmHome(key, by, this.#now(), true));
    const waiting = state?.kind === "pending" ? state.waitingFor.map((server) => this.#deployment.server(server)?.name ?? server) : [];
    this.#log(`${by} made this server ${this.#homeName(key)} without waiting (generation ${record.generation})${waiting.length > 0 ? `; it had not been acknowledged by ${waiting.join(", ")}` : ""}`);
    await this.afterChange();
  }

  moveDirectoryHome(to: string, by: string): Promise<void> {
    return this.moveHome(DIRECTORY_HOME, to, by);
  }

  takeOverDirectoryHome(by: string): Promise<void> {
    return this.takeOverHome(DIRECTORY_HOME, by);
  }

  confirmDirectoryHomeNow(by: string): Promise<void> {
    return this.confirmHomeNow(DIRECTORY_HOME, by);
  }

  // -------------------------------------------------------------------------
  // Databases across servers

  /** Every open database here has its catalog record and is in this server's holds; names follow the catalog; replicas retired by another server leave. */
  async #reconcileDatabases(): Promise<void> {
    const now = this.#now();
    const at = now.toISOString();
    for (const state of this.#options.databases.list()) {
      if (state.status !== "open") continue;
      const { record } = state;
      const catalog = this.#deployment.catalogEntry(record.databaseId);
      if (catalog === undefined && record.home === this.serverId) {
        // A database made before servers shared a catalog.
        await this.#deployment.changeCatalog(record.databaseId, (current) =>
          current !== undefined
            ? current
            : {
                databaseId: record.databaseId,
                name: record.name,
                nameAt: record.createdAt,
                createdAt: record.createdAt,
                createdBy: record.createdBy,
                createdOn: this.serverId,
                home: { generation: 1, home: this.serverId, kind: "start", at: record.createdAt, by: record.createdBy, on: this.serverId },
                retired: {},
              },
        );
      } else if (catalog !== undefined && catalog.name !== record.name) {
        await this.#options.databases.rename(record.databaseId, catalog.name);
      }
    }
    // A replica another server removed: it leaves this server.
    for (const state of this.#options.databases.list()) {
      if (state.status !== "open") continue;
      const catalog = this.#deployment.catalogEntry(state.record.databaseId);
      if (catalog === undefined) continue;
      const { instanceId } = await this.#driver.call("database.info", { handle: state.handle });
      if (!Object.hasOwn(catalog.retired, instanceId)) continue;
      const kept = await this.#options.databases.drop(state.record.databaseId, now);
      this.#log(`Database ${JSON.stringify(state.record.name)} (${state.record.databaseId}) was removed from this server by another; its file is kept as ${kept ?? "nothing"} for 30 days`);
    }
    const holds: Record<string, string> = {};
    for (const state of this.#options.databases.list()) {
      if (state.status !== "open") continue;
      const { instanceId } = await this.#driver.call("database.info", { handle: state.handle });
      holds[state.record.databaseId] = instanceId;
    }
    await this.#deployment.changeHolds(now, () => holds);
    void at;
  }

  /** A database made here: its catalog record (this server its home) and this server's holds. */
  async databaseCreated(state: OpenDatabase): Promise<void> {
    const { record } = state;
    await this.#deployment.changeCatalog(record.databaseId, (current) =>
      current !== undefined
        ? current
        : {
            databaseId: record.databaseId,
            name: record.name,
            nameAt: record.createdAt,
            createdAt: record.createdAt,
            createdBy: record.createdBy,
            createdOn: this.serverId,
            home: { generation: 1, home: this.serverId, kind: "start", at: record.createdAt, by: record.createdBy, on: this.serverId },
            retired: {},
          },
    );
    await this.#reconcileDatabases();
  }

  /**
   * The other servers of the deployment that hold a database. A replica here
   * that they hold too is never put back in place from a backup: the others
   * would take it for the replica that went back. It gets a new replica instead.
   */
  otherHolders(databaseId: string): { serverId: string; name: string }[] {
    return this.#deployment.holders(databaseId).flatMap((server) => (server.serverId === this.serverId ? [] : [{ serverId: server.serverId, name: server.name }]));
  }

  /** The server of the deployment whose own this replica of a database is, if any. */
  holderOf(databaseId: string, instanceId: string): { serverId: string; name: string } | undefined {
    const holder = this.#deployment.holders(databaseId).find((server) => server.holds[databaseId] === instanceId);
    return holder === undefined ? undefined : { serverId: holder.serverId, name: holder.name };
  }

  /** Where this server stands with a database's home, and who that is. */
  homeView(databaseId: string) {
    const record = this.#deployment.homeRecord(databaseId);
    const state = this.#deployment.homeOf(databaseId);
    if (record === undefined || state === undefined) return undefined;
    const home = this.#deployment.server(record.home);
    return {
      serverId: record.home,
      name: home?.name ?? record.home,
      publicUrl: home?.publicUrl ?? null,
      here: state.kind === "home",
      state: state.kind,
      kind: record.kind,
      generation: record.generation,
      removed: home?.removed != null,
      waitingFor: state.kind === "pending" ? [...state.waitingFor] : [],
    };
  }

  /** Refuses a change only the home may make, unless this server is the database's home. */
  requireHome(databaseId: string, what: string): void {
    const view = this.homeView(databaseId);
    if (view === undefined || view.here) return;
    const where = view.removed ? `its home, ${view.name}, was removed: another server holding it must become its home first` : `change it on its home, ${view.name}`;
    throw new PeerError("NOT_HOME", `Only the database's home may change ${what}: ${where}`, { home: view.serverId, homeName: view.name, homeUrl: view.publicUrl, state: view.state, homeRemoved: view.removed });
  }

  /** Renames a database, on its home: the catalog, and this server's registry. */
  async renameDatabase(databaseId: string, name: string): Promise<void> {
    this.requireHome(databaseId, "its name");
    const at = this.#now().toISOString();
    await this.#deployment.changeCatalog(databaseId, (current) => (current === undefined || current.name === name ? current : { ...current, name, nameAt: at }));
    await this.#options.databases.rename(databaseId, name);
  }

  #register(state: OpenDatabase, target: ServerRecord): Promise<{ ticket: JsonObject }> {
    return this.#driver.call("replicas.register", { handle: state.handle, principal: SERVER_PRINCIPAL, name: target.name });
  }

  #heldHere(databaseId: string): OpenDatabase {
    const state = this.#options.databases.get(databaseId);
    if (state === undefined || state.status !== "open") throw new PeerError("NOT_FOUND", `This server doesn't hold database ${databaseId}`);
    return state;
  }

  /**
   * Adds a database held here to another server: a ticket, made here, sent
   * at once if this server runs a link to it, else kept for it to collect in
   * its next round over its link to this server. LINK_NEEDED when neither
   * runs a link to the other.
   */
  async addToServer(databaseId: string, serverId: string, by: string): Promise<Delivery> {
    const state = this.#heldHere(databaseId);
    const target = this.#deployment.server(serverId);
    if (target === undefined) throw new PeerError("NOT_FOUND", `There is no server ${serverId}`);
    if (target.removed !== null) throw new PeerError("SERVER_REMOVED", `${target.name} was removed from the deployment`);
    if (Object.hasOwn(target.holds, databaseId) || serverId === this.serverId) throw new PeerError("ALREADY_HELD", `${target.name} holds this database already`);
    const run = this.runLinks().find((link) => link.peer === serverId);
    const theirs = this.#deployment.links().some((link) => link.runner === serverId && link.peer === this.serverId && link.status === "active");
    if (run === undefined && !theirs) {
      throw new PeerError("LINK_NEEDED", `There is no link between this server and ${target.name} yet: link them first`, { serverId });
    }
    const { ticket } = await this.#register(state, target);
    const name = JSON.stringify(state.record.name);
    if (run !== undefined) {
      // The catalog record reaches it first, so it knows the database the ticket is for.
      await this.runRound(run.linkId);
      try {
        await callPeer(this.#options.fetch, run.peerUrl, "/tickets/deliver", { body: { databaseId, ticket }, token: run.token });
      } catch (error) {
        throw this.#asPeerError(error, target.name);
      }
      this.#log(`Database ${name} added to ${target.name} by ${by}: the ticket was delivered`);
      void this.runRound(run.linkId).catch(() => undefined);
      return "delivered";
    }
    await this.#serverDb.putRecord("outgoingTicket", { ticketId: randomUUID(), databaseId, target: serverId, ticket, createdAt: this.#now().toISOString() });
    this.#log(`Database ${name} added to ${target.name} by ${by}: the ticket waits for its next round with this server`);
    return "collect";
  }

  /** Adds a database another server holds to this one: asks a holder this server runs a link to for a ticket. */
  async addHere(databaseId: string, by: string): Promise<void> {
    if (this.#options.databases.get(databaseId) !== undefined) throw new PeerError("ALREADY_HELD", "This server holds this database already");
    const catalog = this.#deployment.catalogEntry(databaseId);
    if (catalog === undefined) throw new PeerError("NOT_FOUND", `There is no database ${databaseId} in the deployment`);
    const holders = this.#deployment.holders(databaseId);
    const run = this.runLinks().find((link) => holders.some((server) => server.serverId === link.peer));
    if (run === undefined) {
      throw new PeerError("LINK_NEEDED", "This server runs no link to a server that holds this database: link to one first", { serverId: holders[0]?.serverId ?? null });
    }
    let answer: { ticket: JsonObject };
    try {
      answer = await callPeer(this.#options.fetch, run.peerUrl, "/tickets/request", { body: { databaseId }, token: run.token });
    } catch (error) {
      throw this.#asPeerError(error, this.#deployment.server(run.peer)?.name ?? run.peer);
    }
    await this.#takeTicket(databaseId, answer.ticket, catalog);
    this.#log(`Database ${JSON.stringify(catalog.name)} added to this server by ${by}, from ${this.#deployment.server(run.peer)?.name ?? run.peer}`);
    await this.runRound(run.linkId);
  }

  async #takeTicket(databaseId: string, ticket: JsonObject, catalog: CatalogRecord): Promise<void> {
    await this.#options.databases.addFromTicket({ ticket, databaseId, name: catalog.name, createdAt: catalog.createdAt, createdBy: catalog.createdBy, home: catalog.home.home });
    await this.#reconcileDatabases();
  }

  /** As the server called: takes a ticket another server delivers. */
  async receiveTicket(caller: PeerCaller, databaseId: string, ticket: JsonObject, replaces?: string, hello?: JsonObject): Promise<void> {
    if (replaces !== undefined) {
      const wanted = this.#serverDb.record("copyWanted", databaseId) as unknown as ReplicaWanted | undefined;
      if (wanted === undefined || wanted.joined !== undefined || wanted.replaces !== replaces || wanted.from !== caller.serverId) {
        throw new PeerError("NOT_ALLOWED", "This server didn't ask that server for a new replica of that database");
      }
      const taken = await this.#takeNewReplica(databaseId, { ticket, hello }, caller.serverId, wanted.by, wanted.empty === true);
      if (taken.replaced === null && hello === undefined) await this.#serverDb.putRecord("copyWanted", { ...wanted, joined: await this.#instanceOf(taken.state) }, { "/requestedAt": "datetime" });
      return;
    }
    if (this.#options.databases.get(databaseId) !== undefined) throw new PeerError("ALREADY_HELD", "This server holds that database already");
    let catalog = this.#deployment.catalogEntry(databaseId);
    if (catalog === undefined) {
      await this.#deployment.reload();
      catalog = this.#deployment.catalogEntry(databaseId);
    }
    if (catalog === undefined) throw new PeerError("NOT_FOUND", "This server doesn't know that database yet: sync the directory first");
    await this.#takeTicket(databaseId, ticket, catalog);
    this.#log(`Database ${JSON.stringify(catalog.name)} added to this server, from ${this.#deployment.server(caller.serverId)?.name ?? caller.serverId}`);
  }

  /** As the server called: the tickets kept for the caller, handed over once. */
  async ticketsFor(caller: PeerCaller): Promise<{ databaseId: string; ticket: JsonObject }[]> {
    const tickets = this.#serverDb.records("outgoingTicket") as unknown as OutgoingTicket[];
    const mine = tickets.filter((entry) => entry.target === caller.serverId);
    for (const entry of mine) await this.#serverDb.deleteRecord("outgoingTicket", entry.ticketId);
    return mine.map((entry) => ({ databaseId: entry.databaseId, ticket: entry.ticket }));
  }

  /**
   * As the server called: the new replicas this server wants from the caller,
   * which runs the link. The caller asks at the start of each of its rounds,
   * so this is also where a replica that joined without its giver's hello is
   * looked at: synced, it is done; found too old, it is asked for again, for
   * an empty replica this time.
   */
  async replicasWantedFrom(caller: PeerCaller): Promise<{ databaseId: string; replaces: string; hello: boolean }[]> {
    const wanted: { databaseId: string; replaces: string; hello: boolean }[] = [];
    for (const entry of (this.#serverDb.records("copyWanted") as unknown as ReplicaWanted[]).filter((one) => one.from === caller.serverId)) {
      const { databaseId, joined } = entry;
      const state = this.#options.databases.get(databaseId);
      if (state?.status !== "open" || (await this.#instanceOf(state)) !== (joined ?? entry.replaces)) {
        // It got another replica meanwhile, or the server stopped just after it got this one.
        await this.#serverDb.deleteRecord("copyWanted", databaseId);
        continue;
      }
      if (joined === undefined) {
        const next = entry.offered === true ? this.#runnerAfter(databaseId, entry.from) : entry.from;
        const { offered: _offered, ...rest } = entry;
        await this.#serverDb.putRecord("copyWanted", { ...rest, from: next, ...(next === caller.serverId ? { offered: true } : {}) }, { "/requestedAt": "datetime" });
        if (next === caller.serverId) wanted.push({ databaseId, replaces: entry.replaces, hello: true });
      } else if (await this.#isStale(state)) {
        const { joined: _joined, ...rest } = entry;
        await this.#serverDb.putRecord("copyWanted", { ...rest, replaces: joined, empty: true, offered: true }, { "/requestedAt": "datetime" });
        this.#log(`Database ${JSON.stringify(state.record.name)} was too old to join the others: an empty replica is asked of ${this.#deployment.server(entry.from)?.name ?? entry.from}`);
        wanted.push({ databaseId, replaces: joined, hello: true });
      } else if (this.#options.databases.oldFile(databaseId)?.joinedAt == null) {
        await this.#serverDb.deleteRecord("copyWanted", databaseId);
      }
    }
    return wanted;
  }

  /** The servers that hold a database and run a link to this one, which can bring it a ticket in their rounds. */
  #runners(databaseId: string): ServerRecord[] {
    return this.#deployment
      .holders(databaseId)
      .filter((server) => server.serverId !== this.serverId && this.#deployment.links().some((link) => link.runner === server.serverId && link.peer === this.serverId && link.status === "active"));
  }

  /** The one to ask after serverId, in turn; the same if there is no other. */
  #runnerAfter(databaseId: string, serverId: string): string {
    const runners = this.#runners(databaseId).map((server) => server.serverId);
    return runners[(runners.indexOf(serverId) + 1) % Math.max(1, runners.length)] ?? serverId;
  }

  async #instanceOf(state: OpenDatabase): Promise<string> {
    return (await this.#driver.call("database.info", { handle: state.handle })).instanceId;
  }

  async #isStale(state: OpenDatabase): Promise<boolean> {
    return (await this.#driver.call("sync.state", { handle: state.handle, principal: SERVER_PRINCIPAL })).stale;
  }

  /**
   * As the server called: a ticket for the caller, for a database held here,
   * with this server's hello. With replaces, for the caller's replica to join
   * again or be replaced: the identity it has is retired here first, so its
   * changes under it are refused from then on. anyway: even though this
   * server's own replica is from an old file (see #giveNewReplica).
   */
  async requestTicket(caller: PeerCaller, databaseId: string, replaces?: string, anyway = false): Promise<TicketGiven> {
    const state = this.#heldHere(databaseId);
    const target = this.#deployment.server(caller.serverId);
    if (target === undefined) throw new PeerError("NOT_FOUND", "This server doesn't know the asking server yet");
    if (replaces !== undefined) return this.#giveNewReplica(state, target, replaces, anyway);
    if (Object.hasOwn(target.holds, databaseId)) throw new PeerError("ALREADY_HELD", `${target.name} holds this database already`);
    const { ticket } = await this.#register(state, target);
    this.#log(`Gave ${target.name} a ticket for database ${JSON.stringify(state.record.name)}`);
    return { ticket, hello: await this.#helloOf(state) };
  }

  async #helloOf(state: OpenDatabase): Promise<JsonObject> {
    return (await this.#driver.call("sync.hello", { handle: state.handle, principal: SERVER_PRINCIPAL })).hello;
  }

  /** In a round this server runs: collects the tickets the peer kept for it, and makes those replicas. */
  async #collectTickets(link: RunLink): Promise<void> {
    const answer = await callPeer<{ tickets: { databaseId: string; ticket: JsonObject }[]; wanted?: { databaseId: string; replaces: string; hello?: boolean }[] }>(this.#options.fetch, link.peerUrl, "/tickets", {
      token: link.token,
    });
    const { tickets } = answer;
    for (const { databaseId, replaces, hello: takesHello } of answer.wanted ?? []) {
      const target = this.#deployment.server(link.peer);
      const state = this.#options.databases.get(databaseId);
      if (target === undefined || state?.status !== "open") continue;
      try {
        const { ticket, hello } = await this.#giveNewReplica(state, target, replaces);
        // Servers up to 0.7.1 refuse a body with anything they don't know.
        await callPeer(this.#options.fetch, link.peerUrl, "/tickets/deliver", { body: { databaseId, ticket, replaces, ...(takesHello === true ? { hello } : {}) }, token: link.token });
      } catch (error) {
        this.#log(`Giving ${target.name} a new replica of database ${JSON.stringify(state.record.name)} failed: ${errorText(error)}`);
      }
    }
    for (const { databaseId, ticket } of tickets) {
      const catalog = this.#deployment.catalogEntry(databaseId);
      if (catalog === undefined || this.#options.databases.get(databaseId) !== undefined) {
        this.#log(`A ticket from ${this.#deployment.server(link.peer)?.name ?? link.peer} for database ${databaseId} was dropped: ${catalog === undefined ? "the database isn't in the catalog here" : "it is here already"}`);
        continue;
      }
      try {
        await this.#takeTicket(databaseId, ticket, catalog);
        this.#log(`Database ${JSON.stringify(catalog.name)} added to this server, from ${this.#deployment.server(link.peer)?.name ?? link.peer}`);
      } catch (error) {
        this.#log(`Making database ${JSON.stringify(catalog.name)} from ${this.#deployment.server(link.peer)?.name ?? link.peer}'s ticket failed: ${errorText(error)}`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // A new replica in place of this server's

  /**
   * Brings this server's replica of a database up to date with a ticket from
   * another server that holds it: for a file that went back, one that is
   * stale, or any other bad file. If it can, the replica joins the others with all it
   * holds: its changes go out and what it missed comes in. If not, an empty
   * replica takes its place and the old file is kept for Recover (see
   * Databases.takeTicket). Either way the server that gives the ticket
   * retires the identity the replica had.
   *
   * Over a link this server runs it is done at once, with the first of those
   * servers that can; when only others run links to this one, in the next
   * round of one of them. LINK_NEEDED when there is no link at all.
   */
  async newReplica(databaseId: string, by: string): Promise<NewReplica> {
    const state = this.#heldHere(databaseId);
    const holders = this.#deployment.holders(databaseId).filter((server) => server.serverId !== this.serverId);
    if (holders.length === 0) throw new PeerError("NOT_ALLOWED", "No other server holds this database: restore it from a backup instead");
    const runs = this.runLinks().filter((link) => holders.some((server) => server.serverId === link.peer));
    if (runs.length > 0) {
      const { run, given } = await this.#askForTicket(state, runs, holders.length);
      const from = { from: run.peer, fromName: this.#deployment.server(run.peer)?.name ?? run.peer };
      let taken = await this.#takeNewReplica(databaseId, given, run.peer, by, false);
      await this.runRound(run.linkId);
      if (taken.replaced === null && (await this.#isStale(taken.state))) {
        // Too old after all, which only that sync could show: the giving
        // server sent no hello, or purged in between.
        this.#log(`Database ${JSON.stringify(state.record.name)} was too old to join the others: it gets an empty replica`);
        const again = await this.#ask(run, databaseId, await this.#instanceOf(taken.state), false);
        taken = await this.#takeNewReplica(databaseId, again, run.peer, by, true);
        await this.runRound(run.linkId);
      }
      return { ...from, delivery: "now", joined: taken.replaced === null, replaced: taken.replaced };
    }
    const [runner] = this.#runners(databaseId);
    if (runner === undefined) {
      throw new PeerError("LINK_NEEDED", "There is no link between this server and another that holds this database: link to one first", { serverId: holders[0]?.serverId ?? null });
    }
    const wanted: ReplicaWanted = { databaseId, replaces: await this.#instanceOf(state), from: runner.serverId, requestedAt: this.#now().toISOString(), by };
    await this.#serverDb.putRecord("copyWanted", { ...wanted }, { "/requestedAt": "datetime" });
    this.#log(`A new replica of database ${JSON.stringify(state.record.name)} asked of ${runner.name} by ${by}: it comes in that server's next round with this one`);
    return { from: runner.serverId, fromName: runner.name, delivery: "waiting", joined: false, replaced: null };
  }

  /**
   * A ticket from the first server that gives one. One whose own replica is from
   * an old file says no while others hold the database, as they may have
   * changes it lost. If every one of them says so there is no better replica,
   * and the first is asked again.
   */
  async #askForTicket(state: OpenDatabase, runs: readonly RunLink[], holders: number): Promise<{ run: RunLink; given: TicketTakenFrom }> {
    const { databaseId } = state.record;
    const replaces = await this.#instanceOf(state);
    const refusals: PeerError[] = [];
    for (const run of runs) {
      // The directory first: that server may not have heard yet of the
      // identity this replica has, if it got it at a start just now.
      await this.runRound(run.linkId).catch(() => undefined);
      try {
        return { run, given: await this.#ask(run, databaseId, replaces, false) };
      } catch (error) {
        if (!(error instanceof PeerError)) throw error;
        refusals.push(error);
      }
    }
    const [first] = runs;
    if (first !== undefined && refusals.length === holders && refusals.every((error) => error.details?.["oldFile"] === true)) {
      return { run: first, given: await this.#ask(first, databaseId, replaces, true) };
    }
    // What a server said matters more than one that can't be reached.
    throw refusals.find((error) => error.details?.["oldFile"] === true) ?? refusals.find((error) => error.code !== "PEER_UNREACHABLE") ?? refusals[0] ?? new PeerError("PEER_FAILED", "No server gave a ticket");
  }

  async #ask(run: RunLink, databaseId: string, replaces: string, anyway: boolean): Promise<TicketTakenFrom> {
    try {
      return await callPeer(this.#options.fetch, run.peerUrl, "/tickets/request", { body: { databaseId, replaces, ...(anyway ? { anyway } : {}) }, token: run.token });
    } catch (error) {
      throw this.#asPeerError(error, this.#deployment.server(run.peer)?.name ?? run.peer);
    }
  }

  /** The new replicas this server waits for, by database ID: who from, and since when. */
  replicasWanted(): ReadonlyMap<string, { from: string; fromName: string; requestedAt: string }> {
    const wanted = this.#serverDb.records("copyWanted") as unknown as ReplicaWanted[];
    return new Map(wanted.map((entry) => [entry.databaseId, { from: entry.from, fromName: this.#deployment.server(entry.from)?.name ?? entry.from, requestedAt: entry.requestedAt }]));
  }

  /**
   * As the giving server: retires the asking server's replica here and makes a
   * ticket for it to join again or be replaced. Not while this server's own
   * replica is from an old file and a third server holds the database too, whose
   * replica may have what this one lost, unless asked anyway.
   */
  async #giveNewReplica(state: OpenDatabase, target: ServerRecord, replaces: string, anyway = false): Promise<TicketGiven> {
    const { databaseId } = state.record;
    if (target.holds[databaseId] !== replaces) throw new PeerError("NOT_ALLOWED", `That isn't ${target.name}'s replica of this database`);
    const others = this.otherHolders(databaseId).filter((server) => server.serverId !== target.serverId);
    const old = this.#options.databases.oldFile(databaseId);
    if (!anyway && others.length > 0 && old !== undefined && old.newReplicaAt === null && old.joinedAt === null) {
      const name = this.#deployment.self?.name ?? "This server";
      throw new PeerError("NOT_ALLOWED", `${name} is using an old file of this database itself: bring that up to date first, on ${name}, or link this server to ${others.map((server) => server.name).join(" or ")}`, { oldFile: true });
    }
    try {
      await this.#driver.call("replicas.retire", { handle: state.handle, principal: SERVER_PRINCIPAL, instanceId: replaces });
    } catch (error) {
      // NOT_FOUND: not known here yet; it never synced with this replica, so it has nothing to refuse.
      if (!(error instanceof DriverError && error.code === "NOT_FOUND")) throw this.#cantGive(error);
    }
    try {
      const { ticket } = await this.#register(state, target);
      const hello = await this.#helloOf(state);
      this.#log(`Gave ${target.name} a ticket for its replica of database ${JSON.stringify(state.record.name)}; the identity that replica had is retired`);
      return { ticket, hello };
    } catch (error) {
      throw this.#cantGive(error);
    }
  }

  #cantGive(error: unknown): unknown {
    return error instanceof DriverError ? new PeerError("NOT_ALLOWED", `${this.#deployment.self?.name ?? "This server"}'s own replica can't give a new one: ${error.message}`, { code: error.code }) : error;
  }

  /** Joins with what the replica here holds, or puts an empty replica in its place. */
  async #takeNewReplica(databaseId: string, { ticket, hello }: TicketTakenFrom, from: string, by: string, empty: boolean): Promise<TicketTaken> {
    const fromName = this.#deployment.server(from)?.name ?? from;
    const taken = await this.#options.databases.takeTicket({ ticket, peer: hello, databaseId, from: fromName, by, now: this.#now(), empty });
    await this.#serverDb.deleteRecord("copyWanted", databaseId).catch(() => undefined);
    this.#held.delete(databaseId);
    await this.#reconcileDatabases();
    return taken;
  }

  /**
   * Removes a database from another server: retires its replica, here. That
   * server takes the database off once the retirement reaches it.
   */
  async removeFromServer(databaseId: string, serverId: string, by: string): Promise<void> {
    const state = this.#heldHere(databaseId);
    if (serverId === this.serverId) throw new PeerError("NOT_ALLOWED", "A server can't remove its own replica: remove it from another server that holds the database");
    const target = this.#deployment.server(serverId);
    const instanceId = target?.holds[databaseId];
    if (target === undefined || instanceId === undefined) throw new PeerError("NOT_FOUND", "That server doesn't hold this database");
    // The home must keep holding the database: without it nobody could
    // change its access lists, and no other server could take it over.
    if (this.#deployment.homeRecord(databaseId)?.home === serverId) {
      throw new PeerError("NOT_ALLOWED", `${target.name} is this database's home: move the home to another server that holds it first`, { home: serverId });
    }
    try {
      await this.#driver.call("replicas.retire", { handle: state.handle, principal: SERVER_PRINCIPAL, instanceId });
    } catch (error) {
      if (error instanceof DriverError) throw new PeerError("NOT_ALLOWED", error.message, { code: error.code });
      throw error;
    }
    const at = this.#now().toISOString();
    await this.#deployment.changeCatalog(databaseId, (current) =>
      current === undefined || Object.hasOwn(current.retired, instanceId) ? current : { ...current, retired: { ...current.retired, [instanceId]: { at, by, on: this.serverId } } },
    );
    this.#log(`Database ${JSON.stringify(state.record.name)} removed from ${target.name} by ${by}: its replica is retired, and it leaves that server once that reaches it`);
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
