// Link tokens. One per link: the server that runs the link (R) sends it as a
// bearer token on every call to the other (P). P keeps only its SHA-256, in
// its server database, never replicated; R keeps the token itself. A token
// is "cromdb-peer.<linkId>.<32 random bytes, base64url>", so P finds the
// link without trying every hash.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { JsonObject } from "@cromdb/driver";
import { isIsoTime } from "../text.js";

const PREFIX = "cromdb-peer.";

/** How long a token is used before R asks for a new one. */
export const ROTATE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
/** How long the old token still works after a rotation, for calls already on their way. */
export const OLD_TOKEN_MS = 10 * 60 * 1000;

export function newToken(linkId: string): string {
  return `${PREFIX}${linkId}.${randomBytes(32).toString("base64url")}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The link a token names, or undefined if it isn't a link token. */
export function tokenLink(token: string): string | undefined {
  if (!token.startsWith(PREFIX)) return undefined;
  const rest = token.slice(PREFIX.length);
  const dot = rest.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const linkId = rest.slice(0, dot);
  return /^[0-9a-f-]{36}$/.test(linkId) && /^[A-Za-z0-9_-]{43}$/.test(rest.slice(dot + 1)) ? linkId : undefined;
}

/** Whether two hex hashes are equal, in constant time. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** A token P accepts, as kept in its server database. */
export interface AcceptedToken {
  readonly linkId: string;
  /** The server that runs the link and sends the token. */
  readonly runner: string;
  readonly hash: string;
  readonly issuedAt: string;
  /** The token it replaced, still accepted until previousUntil. */
  readonly previousHash: string | null;
  readonly previousUntil: string | null;
}

/** A link this server runs, with the token it sends, as kept in its server database. */
export interface RunLink {
  readonly linkId: string;
  readonly peer: string;
  /** Where this server calls the peer. */
  readonly peerUrl: string;
  readonly token: string;
  readonly tokenIssuedAt: string;
}

function text(content: JsonObject, key: string): string | undefined {
  const value = Object.hasOwn(content, key) ? content[key] : undefined;
  return typeof value === "string" ? value : undefined;
}

function textOrNull(content: JsonObject, key: string): string | null | undefined {
  const value = Object.hasOwn(content, key) ? content[key] : undefined;
  return value === null ? null : typeof value === "string" ? value : undefined;
}

export function readAcceptedToken(content: JsonObject): AcceptedToken | undefined {
  const record = {
    linkId: text(content, "linkId"),
    runner: text(content, "runner"),
    hash: text(content, "hash"),
    issuedAt: text(content, "issuedAt"),
    previousHash: textOrNull(content, "previousHash"),
    previousUntil: textOrNull(content, "previousUntil"),
  };
  return Object.values(record).some((value) => value === undefined) || !isIsoTime(record.issuedAt) ? undefined : (record as AcceptedToken);
}

export function acceptedTokenContent(token: AcceptedToken): JsonObject {
  return { ...token };
}

export function readRunLink(content: JsonObject): RunLink | undefined {
  const record = {
    linkId: text(content, "linkId"),
    peer: text(content, "peer"),
    peerUrl: text(content, "peerUrl"),
    token: text(content, "token"),
    tokenIssuedAt: text(content, "tokenIssuedAt"),
  };
  return Object.values(record).some((value) => value === undefined) || !isIsoTime(record.tokenIssuedAt) ? undefined : (record as RunLink);
}

export function runLinkContent(link: RunLink): JsonObject {
  return { ...link };
}

/** Whether token is accepted for this link at now: the current one, or the previous one in its last minutes. */
export function accepts(accepted: AcceptedToken, token: string, now: Date): boolean {
  const hash = hashToken(token);
  if (sameHash(hash, accepted.hash)) return true;
  return accepted.previousHash !== null && accepted.previousUntil !== null && now.toISOString() < accepted.previousUntil && sameHash(hash, accepted.previousHash);
}
