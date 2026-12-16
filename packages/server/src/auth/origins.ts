// The allowed origins: the web apps on other addresses whose pages may call
// this server's API with the person's session. Exact origins only (scheme,
// host and port), never a pattern. Pure.
//
// Which origins may call is decided by the list alone. The public suffix
// list (tldts) is used only to warn when a listed app is on another site
// than the server, where browsers don't send the session cookie.

import { isIP } from "node:net";
import { getDomain } from "tldts";

/** At most this many allowed origins. */
export const MAX_ALLOWED_ORIGINS = 50;

type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const bad = (problem: string): Checked<never> => ({ ok: false, problem });

/**
 * One origin as typed, in the form a browser sends it in Origin: scheme http
 * or https, host in lower case, the port only when it isn't the scheme's
 * default, nothing after it. A trailing slash is allowed and dropped.
 */
export function parseOrigin(text: string): Checked<string> {
  const typed = text.trim();
  if (typed === "*" || typed.includes("*")) {
    return bad(`${JSON.stringify(typed)} is a pattern; list each app's address exactly, such as https://app.example.org`);
  }
  if (typed === "null") {
    return bad('"null" is not an address; list each app\'s address exactly, such as https://app.example.org');
  }
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return bad(`${JSON.stringify(typed)} is not an address such as https://app.example.org`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return bad(`${JSON.stringify(typed)} must start with https:// or http://`);
  }
  if (url.username !== "" || url.password !== "" || typed.includes("@")) {
    return bad(`${JSON.stringify(typed)} may not contain a user name or password`);
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || /[?#]/.test(typed) || /^[a-z]+:\/\/[^/]*\/./i.test(typed)) {
    return bad(`${JSON.stringify(typed)} must be only the scheme, host and port, such as https://app.example.org:8443, with no path`);
  }
  if (url.hostname.endsWith(".")) {
    return bad(`${JSON.stringify(typed)} ends its host name with a dot; leave it out`);
  }
  return ok(url.origin);
}

/**
 * The list as typed: origins separated by commas, spaces or new lines. Empty
 * text is an empty list. Each is checked by parseOrigin; a repeat is refused.
 */
export function parseAllowedOrigins(text: string): Checked<string[]> {
  const parts = text.split(/[\s,]+/).filter((part) => part !== "");
  return checkAllowedOrigins(parts);
}

/** A list of origins, each checked by parseOrigin and kept in its browser form; at most MAX_ALLOWED_ORIGINS, no repeats. */
export function checkAllowedOrigins(values: readonly string[]): Checked<string[]> {
  if (values.length > MAX_ALLOWED_ORIGINS) {
    return bad(`allowedOrigins may list at most ${MAX_ALLOWED_ORIGINS} addresses`);
  }
  const origins: string[] = [];
  for (const value of values) {
    const checked = parseOrigin(value);
    if (!checked.ok) return bad(`allowedOrigins: ${checked.problem}`);
    if (origins.includes(checked.value)) return bad(`allowedOrigins lists ${checked.value} twice`);
    origins.push(checked.value);
  }
  return ok(origins);
}

/**
 * The first problem with a list as given, and which entry it is about (its
 * index), for a page to show at that entry: an entry that isn't an origin,
 * a repeat, or the server's own address. Too many entries is about the list
 * as a whole (no index).
 */
export function originListProblem(values: readonly string[], publicUrl: string): { readonly index?: number; readonly problem: string } | undefined {
  const own = new URL(publicUrl).origin;
  const seen: string[] = [];
  for (const [index, value] of values.entries()) {
    const checked = parseOrigin(value);
    if (!checked.ok) return { index, problem: `allowedOrigins: ${checked.problem}` };
    if (checked.value === own) return { index, problem: ownOriginProblem(own) };
    if (seen.includes(checked.value)) return { index, problem: `allowedOrigins lists ${checked.value} twice` };
    seen.push(checked.value);
  }
  if (values.length > MAX_ALLOWED_ORIGINS) return { problem: `allowedOrigins may list at most ${MAX_ALLOWED_ORIGINS} addresses` };
  return undefined;
}

/** Why the server's own address can't be listed. */
export function ownOriginProblem(own: string): string {
  return `allowedOrigins lists ${own}, this server's own address, which is always allowed: leave it out`;
}

/** Whether a stored list is well formed: what readSettings accepts. */
export function isOriginList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  const checked = checkAllowedOrigins(value.filter((item): item is string => typeof item === "string"));
  return checked.ok && checked.value.length === value.length && checked.value.every((origin, i) => origin === value[i]);
}

function bareHost(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

/**
 * The site of an origin or URL, as browsers judge it for cookies: the scheme
 * and the registrable domain (the public suffix list, its private part
 * included), or the whole host where there is none (an IP address,
 * localhost, a single-label name). Ports don't count.
 */
export function siteOf(address: string): string {
  const url = new URL(address);
  const host = bareHost(url.hostname);
  const domain = isIP(host) === 0 ? getDomain(host, { allowPrivateDomains: true }) : null;
  return `${url.protocol}//${domain ?? host}`;
}

export type OriginWarningReason = "otherSite" | "plainHttp";

export interface OriginWarning {
  readonly origin: string;
  readonly reason: OriginWarningReason;
  readonly message: string;
}

/**
 * What to tell a server admin about the listed origins. Saving is still
 * allowed: these are warnings.
 * - otherSite: another site than the public URL, so browsers don't send the
 *   session cookie with its calls (http next to https counts as another
 *   site too).
 * - plainHttp: the app or the server is plain http while the other is
 *   https, or the app is plain http off this machine: its pages can be
 *   changed on the way, scripts included, and those act as the person.
 */
export function originWarnings(publicUrl: string, origins: readonly string[]): OriginWarning[] {
  const warnings: OriginWarning[] = [];
  const serverSite = siteOf(publicUrl);
  const serverScheme = new URL(publicUrl).protocol;
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.protocol !== serverScheme) {
      warnings.push({
        origin,
        reason: "plainHttp",
        message: `${origin} is ${url.protocol === "http:" ? "plain http while this server is https" : "https while this server is plain http"}. Browsers count that as another site, so sign-in won't reach it, and a plain http page can be changed on the way, scripts included. Use https for both.`,
      });
    } else if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
      warnings.push({
        origin,
        reason: "plainHttp",
        message: `${origin} is plain http and leaves this machine: its pages can be changed on the way, scripts included, and those scripts act as the person signed in. Use https on a network you don't trust.`,
      });
    }
    if (url.protocol === serverScheme && siteOf(origin) !== serverSite) {
      warnings.push({
        origin,
        reason: "otherSite",
        message: `Sign-in won't reach an app on ${origin}: it is another site than this server (${new URL(publicUrl).host}), so browsers don't send this server's cookie with its calls. Apps on other sites need API tokens, which come later.`,
      });
    }
  }
  return warnings;
}

/** Whether a URL host is this machine: localhost or a loopback address. */
export function isLoopbackHost(hostname: string): boolean {
  const host = bareHost(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (isIP(host) === 4) {
    return host.startsWith("127.");
  }
  return host === "::1";
}
