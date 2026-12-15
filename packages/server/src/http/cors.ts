// CORS for web apps on the allowed origins (the allowedOrigins setting): the
// answers that let their pages call the API with the person's session.
//
// Only under /api/v0/, never on the routes other servers call
// (/api/v0/peer/) and never on the server-admin routes, which stay reachable
// only from the server's own pages. An origin that isn't listed gets no CORS
// headers at all, so its pages can't read any answer. The step runs before
// anything else can answer, so every answer carries the headers, errors
// included (a 503's Retry-After must be readable).

import type { RequestHandler } from "express";
import { API_PREFIX, appsMayCall, isPeerPath, type Method, type Route } from "./route.js";

/** What a browser may send. Accept is safe already; Authorization comes with API tokens. */
export const ALLOW_HEADERS = "Content-Type, If-Match";
/** What the client reads from an answer, besides the body. */
export const EXPOSE_HEADERS = "ETag, Retry-After";
/** Every method in the route table. */
export const ALLOW_METHODS = "GET, POST, PUT, DELETE";
/** How long a browser may keep a preflight's answer: 10 minutes, so a removed origin stops working soon. */
export const MAX_AGE_SECONDS = 600;

interface Pattern {
  readonly method: Method;
  readonly regex: RegExp;
  readonly open: boolean;
}

function patternOf(route: Route): Pattern {
  const source = route.path
    .split(/\{[A-Za-z0-9_]+\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]+");
  return { method: route.method, regex: new RegExp(`^${source}/?$`, "i"), open: appsMayCall(route) };
}

/**
 * Whether apps on the allowed origins may call this method and path: under
 * /api/v0/, not a peer route, and not a server-admin route. A path no route
 * answers is open too, so an app can read its 404. The routes themselves
 * check again (app.ts), so a server-admin route never answers an app.
 */
export function openToApps(routes: readonly Route[]): (method: string, path: string) => boolean {
  const patterns = routes.filter((route) => route.path.startsWith(API_PREFIX)).map(patternOf);
  return (method, path) => {
    if (!path.toLowerCase().startsWith(API_PREFIX) || isPeerPath(path.toLowerCase())) return false;
    // As Express matches: any case, a trailing slash allowed, HEAD as GET.
    const lower = method.toLowerCase() === "head" ? "get" : method.toLowerCase();
    const found = patterns.find((pattern) => pattern.method === lower && pattern.regex.test(path));
    return found === undefined || found.open;
  };
}

/**
 * The CORS step. allowedOrigins is read on every request, as the setting
 * takes effect when saved.
 */
export function cors(routes: readonly Route[], allowedOrigins: () => readonly string[]): RequestHandler {
  const open = openToApps(routes);
  return (req, res, next) => {
    const path = req.path.toLowerCase();
    if (!path.startsWith(API_PREFIX) || isPeerPath(path)) {
      next();
      return;
    }
    res.setHeader("Vary", "Origin");
    const origin = req.headers.origin;
    const requested = req.get("access-control-request-method");
    const preflight = req.method === "OPTIONS" && requested !== undefined;
    const method = preflight ? requested : req.method;
    const allowed = origin !== undefined && allowedOrigins().includes(origin) && open(method, req.path);
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Expose-Headers", EXPOSE_HEADERS);
    }
    if (preflight) {
      if (allowed) {
        res.setHeader("Access-Control-Allow-Methods", ALLOW_METHODS);
        res.setHeader("Access-Control-Allow-Headers", ALLOW_HEADERS);
        res.setHeader("Access-Control-Max-Age", String(MAX_AGE_SECONDS));
      }
      res.status(204).end();
      return;
    }
    next();
  };
}

/** The CORS headers an answer may carry; a route apps may not call removes them. */
export const CORS_ANSWER_HEADERS = ["Access-Control-Allow-Origin", "Access-Control-Allow-Credentials", "Access-Control-Expose-Headers"] as const;
