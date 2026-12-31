// What a route in the route table is. Express registers routes only from the
// table (app.ts) and openapi.json is generated only from it (openapi.ts), so
// the two can't drift apart.

import type { Sessions } from "../auth/sessions.js";
import type { LoginStates } from "../auth/login-states.js";
import type { LogoutReturns } from "../auth/logout-returns.js";
import type { OidcClient } from "../auth/oidc.js";
import type { Backups } from "../backups/backups.js";
import type { Bookmarks } from "../bookmarks.js";
import type { Databases } from "../databases.js";
import type { Deployment } from "../directory/deployment.js";
import type { Directory, PersonEntry } from "../directory/directory.js";
import type { JoiningView } from "../peers/joiner.js";
import type { PeerCaller, Peers } from "../peers/peers.js";
import type { ServerAdmin } from "../server-admin.js";
import type { Settings } from "../settings.js";
import { ErrorBody, type Schema } from "./schemas.js";

export type Method = "get" | "post" | "put" | "delete";

/**
 * none: anyone. person: an active person with a session. serverAdmin: a
 * server admin with a session. peer: another server of the deployment, with
 * its link's token (Authorization: Bearer), never a cookie.
 */
export type Auth = "none" | "person" | "serverAdmin" | "peer";

/** Where the routes other servers call live. They take no cookies, need no Origin, and take larger bodies. */
export const PEER_PREFIX = "/api/v0/peer/";

export function isPeerPath(path: string): boolean {
  return path.startsWith(PEER_PREFIX);
}

/** The API's paths. */
export const API_PREFIX = "/api/v0/";

/**
 * Whether web apps on the allowed origins (the allowedOrigins setting) may
 * call a route with the person's session: the API's routes but the
 * server-admin and peer ones, and logging out (a form the app's page sends).
 * The server-admin routes stay reachable only from the server's own pages.
 */
export function appsMayCall(route: Pick<Route, "path" | "auth" | "operationId">): boolean {
  if (route.auth === "serverAdmin" || route.auth === "peer" || isPeerPath(route.path)) return false;
  return route.path.startsWith(API_PREFIX) || route.operationId === "logout";
}

export interface ResponseDoc {
  readonly description: string;
  /** A JSON body with this schema. */
  readonly json?: Schema;
  /** An HTML page. */
  readonly html?: true;
  /** A redirect: Location is set. */
  readonly redirect?: true;
  /** The ETag header is set: the version to send back in If-Match. */
  readonly etag?: true;
  /** The Location header names the new resource. */
  readonly location?: true;
  /** Set-Cookie is sent. */
  readonly setsCookie?: true;
}

export interface CookieNames {
  readonly session: string;
  readonly login: string;
}

/** What handlers use. */
export interface Services {
  /** The settings in effect: read on every request, as the live ones change when saved. */
  readonly settings: Settings;
  /** The server's settings, restart and status, for the server-admin routes. */
  readonly admin: ServerAdmin;
  /** The backups folder's sets, and Back up now. */
  readonly backups: Backups;
  readonly directory: Directory;
  /** The servers, links and the directory's home, from the directory. */
  readonly deployment: Deployment;
  /** Joins, links, tokens and sync with the other servers. */
  readonly peers: Peers;
  /** The databases the server serves. */
  readonly databases: Databases;
  /** Where each database's file was last seen, to notice an old one put back. */
  readonly bookmarks: Bookmarks;
  readonly sessions: Sessions;
  readonly loginStates: LoginStates;
  /** Logouts on their way back to an app on another address. */
  readonly logoutReturns: LogoutReturns;
  readonly oidc: OidcClient;
  readonly cookies: CookieNames;
  /** Cookies get Secure, and __Host-/__Secure- names, when the public URL is https. */
  readonly secure: boolean;
  readonly now: () => Date;
  readonly log: (message: string) => void;
  /** openapi.json, as served. */
  readonly openapi: Readonly<Record<string, unknown>>;
  /** While the server waits to join a deployment: what its waiting screen shows. */
  readonly joining?: (() => JoiningView | undefined) | undefined;
}

export interface Context {
  readonly services: Services;
  /** The person logged in, if any; always set on person and serverAdmin routes. */
  readonly person: PersonEntry | undefined;
  /** The server calling, on peer routes. */
  readonly peer?: PeerCaller | undefined;
  /** The caller's address (the proxy's X-Forwarded-For when trustProxy is on). */
  readonly address: string;
  readonly params: Readonly<Record<string, string>>;
  /** Query parameters, checked against the route's query schema when it has strictQuery. */
  readonly query: Readonly<Record<string, unknown>>;
  /** The JSON body, checked against the route's body schema. */
  readonly body: unknown;
  /** The version in If-Match, without quotes; set on routes with ifMatch. */
  readonly ifMatch: string | undefined;
  /** The session cookie's values, as sent. */
  readonly sessionIds: readonly string[];
  /** The login cookie's values, as sent. */
  readonly loginIds: readonly string[];
  /** The query string as sent, for the login callback only. */
  readonly rawQuery: URLSearchParams;
}

export interface Reply {
  readonly status: number;
  readonly json?: unknown;
  readonly html?: string;
  readonly location?: string;
  /** The version for ETag, without quotes. */
  readonly etag?: string;
  readonly cookies?: readonly string[];
}

export interface Route {
  readonly method: Method;
  /** OpenAPI form: /api/v0/people/{personId}. */
  readonly path: string;
  readonly operationId: string;
  readonly summary: string;
  readonly tag: "browser" | "server" | "administration" | "people" | "invitations" | "databases" | "documents";
  readonly auth: Auth;
  /** If-Match is required (428 without it). */
  readonly ifMatch?: boolean;
  /** Works on a replica that takes no changes (a search, say): never refused as READ_ONLY. */
  readonly worksReadOnly?: boolean;
  /** Query parameters, all optional. */
  readonly query?: Readonly<Record<string, Schema>>;
  /** Unknown or malformed query parameters are refused (400). Browser routes are lenient. */
  readonly strictQuery?: boolean;
  /** Path parameter names with what they are. */
  readonly pathParams?: Readonly<Record<string, string>>;
  readonly body?: Schema;
  /** The route's own responses; generic ones are added by allResponses. */
  readonly responses: Readonly<Record<number, ResponseDoc>>;
  readonly handler: (context: Context) => Promise<Reply> | Reply;
}

const error = (description: string): ResponseDoc => ({ description, json: ErrorBody });

/**
 * Every response a route can give: its own, and the ones that follow from
 * what it is (needs a session, changes state, takes a body, needs If-Match).
 */
export function allResponses(route: Route): Readonly<Record<number, ResponseDoc>> {
  const responses: Record<number, ResponseDoc> = {};
  const add = (status: number, doc: ResponseDoc) => {
    const before = responses[status];
    responses[status] = before === undefined ? doc : { ...doc, description: `${before.description} ${doc.description}` };
  };
  const changes = route.method !== "get";
  const peer = isPeerPath(route.path);
  if (route.body !== undefined || route.strictQuery === true || route.ifMatch === true) {
    add(400, error("INVALID_INPUT: the body, a query parameter or If-Match is not valid."));
  }
  if (route.auth === "peer") {
    add(401, error("PEER_UNAUTHENTICATED: no link token, or one this server doesn't know. PEER_REVOKED: the link was revoked, or the calling server removed."));
    add(429, error("RATE_LIMITED: too many failed token checks from this address in the last minute; try again after Retry-After seconds."));
  } else if (route.auth !== "none") {
    add(
      401,
      error(
        appsMayCall(route)
          ? 'UNAUTHENTICATED: no session, or it has expired. details.reason "CROSS_SITE": the call came from an app on an allowed origin that is another site than this server, so the browser sent no session cookie; logging in again won\'t help.'
          : "UNAUTHENTICATED: no session, or it has expired.",
      ),
    );
  }
  if (changes && !peer) {
    add(
      403,
      error(
        appsMayCall(route)
          ? "BAD_ORIGIN: the request doesn't come from this server's pages or from an app on an allowed origin (Origin, Sec-Fetch-Site)."
          : "BAD_ORIGIN: the request doesn't come from this server's pages (Origin, Sec-Fetch-Site).",
      ),
    );
  }
  if (route.auth === "serverAdmin") {
    add(403, error("ACCESS_DENIED: only server admins may do this (details.reason \"serverAdmin\")."));
  }
  if (route.ifMatch === true) {
    add(412, error("STALE_VERSION: If-Match is not the current version."));
    add(428, error("IF_MATCH_REQUIRED: send the version from ETag in If-Match."));
  }
  if (changes) {
    add(413, error(peer ? "TOO_LARGE: the body is over 32 MB." : "TOO_LARGE: the body is over 1 MB."));
    add(415, error("UNSUPPORTED_MEDIA_TYPE: a body must be application/json."));
  }
  add(500, error("INTERNAL: a fault in the server; it is logged."));
  if (!JOINING_ROUTES.includes(route.operationId)) {
    add(503, error("JOINING: this server is waiting to join a deployment; until then only its waiting screen works."));
  }
  if (route.path.includes("{databaseId}") && !peer && changes && route.worksReadOnly !== true) {
    add(409, error("READ_ONLY: this server's replica of the database takes no changes now (see its state)."));
  }
  if (route.path.includes("{databaseId}") && !peer) {
    add(503, error("DATABASE_RESTORING: a restore holds the database; try again after Retry-After seconds."));
  }
  if (holdsWrites(route)) {
    add(
      503,
      error(
        "SYNC_PENDING: for people and invitations after a start, and for a database whose replica the server can't tell is the latest: changes wait until this server has synced with another server that holds it; try again after Retry-After seconds, or a server admin takes writes at once on the Servers page.",
      ),
    );
  }
  for (const [status, doc] of Object.entries(route.responses)) {
    responses[Number(status)] = doc;
  }
  return responses;
}

/** The routes that change the directory for people: held, like a database's changes, until a first sync after a start. */
export const DIRECTORY_WRITES: readonly string[] = ["invite", "revokeInvitation", "disablePerson", "enablePerson", "setServerAdmin"];

/** Whether a route's changes wait while writes are held: a database's (by {databaseId}) or the directory's. */
export function holdsWrites(route: Route): boolean {
  if (DIRECTORY_WRITES.includes(route.operationId)) return true;
  return route.path.includes("{databaseId}") && !isPeerPath(route.path) && route.method !== "get" && route.worksReadOnly !== true;
}

/** The routes a server answers while it waits to join a deployment: everything else is 503 JOINING. */
export const JOINING_ROUTES: readonly string[] = ["health", "openapi", "about", "getJoining"];

/** The Express form of an OpenAPI path: {name} becomes :name. */
export function expressPath(path: string): string {
  return path.replace(/\{([A-Za-z0-9_]+)\}/g, ":$1");
}
