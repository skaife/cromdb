// How one server calls another: JSON over HTTP(S), to the other's
// /api/v0/peer/ routes. Before a link exists, requests are signed with the
// caller's key (join, asking for a token); afterwards they carry the link's
// token. Never cookies.

import { randomBytes } from "node:crypto";
import type { Fetch } from "../auth/oidc.js";
import { signPayload } from "./keys.js";

/** How long one call may take before it counts as unreachable. */
export const CALL_TIMEOUT_MS = 60_000;

/** Why a call to another server failed. */
export type PeerFailure =
  /** No answer: refused connection, a name that doesn't resolve, a timeout. */
  | "unreachable"
  /** It answered with one of its API errors: code says which. */
  | "refused"
  /** The link's token is revoked, or the server was removed: 401 PEER_REVOKED. */
  | "revoked"
  /** Something in front of it (a proxy) refused the body as too large: 413 without an API error. */
  | "tooLarge"
  /** It answered something that isn't its API: another program at that address, or a proxy's error page. */
  | "notApi";

export class PeerCallError extends Error {
  readonly failure: PeerFailure;
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;
  constructor(failure: PeerFailure, message: string, status?: number, code?: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = "PeerCallError";
    this.failure = failure;
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** A signed request body: the payload and the caller's signature over its canonical JSON. */
export interface Signed<T> {
  readonly payload: T;
  readonly signature: string;
}

/** Signs a payload, adding the time and a nonce, which the receiver checks against replays. */
export function signed<T extends object>(privateKey: string, payload: T, now: Date): Signed<T & { at: string; nonce: string }> {
  const full = { ...payload, at: now.toISOString(), nonce: randomBytes(16).toString("base64url") };
  return { payload: full, signature: signPayload(privateKey, full) };
}

/** The peer route's address on a server whose base URL is url (no trailing slash). */
export function peerUrl(url: string, path: string): string {
  return `${url.replace(/\/+$/, "")}/api/v0/peer${path}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Calls one peer route. method GET sends no body. token, if given, is sent as a bearer token. */
export async function callPeer<T>(fetchFn: Fetch, url: string, path: string, options: { method?: "GET" | "POST"; body?: unknown; token?: string; timeoutMs?: number } = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.token !== undefined) headers["authorization"] = `Bearer ${options.token}`;
  const target = peerUrl(url, path);
  let response: Response;
  try {
    response = await fetchFn(target, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? CALL_TIMEOUT_MS),
    });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : error instanceof Error && error.name === "TimeoutError" ? ": no answer in time" : "";
    throw new PeerCallError("unreachable", `${hostOf(url)} can't be reached${cause}`);
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  const apiError =
    typeof body === "object" && body !== null && "error" in body && typeof (body as { error: unknown }).error === "object"
      ? ((body as { error: { code?: unknown; message?: unknown; details?: unknown } }).error)
      : undefined;
  if (response.ok && body !== undefined && apiError === undefined) {
    return body as T;
  }
  if (apiError !== undefined && typeof apiError.code === "string") {
    const message = typeof apiError.message === "string" ? apiError.message : apiError.code;
    const details = typeof apiError.details === "object" && apiError.details !== null ? (apiError.details as Record<string, unknown>) : undefined;
    const failure: PeerFailure = apiError.code === "PEER_REVOKED" ? "revoked" : "refused";
    throw new PeerCallError(failure, message, response.status, apiError.code, details);
  }
  if (response.status === 413) {
    throw new PeerCallError(
      "tooLarge",
      `Something in front of ${hostOf(url)}, a reverse proxy most likely, refused a request as too large (HTTP 413). Let it pass bodies up to 32 MB under /api/v0/peer/.`,
      413,
    );
  }
  throw new PeerCallError("notApi", `${hostOf(url)} answered HTTP ${response.status}, which isn't a CromDB server's answer`, response.status);
}
