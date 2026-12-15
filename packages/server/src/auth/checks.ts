// Checks on what a browser sends: where to go after login or logout, and
// where a request comes from. Pure.

const MAX_RETURN_TO = 2000;

/** A path on this server, or "/" for anything that isn't one. */
function safePath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\s\p{Cc}]/u.test(value)) {
    return "/";
  }
  // The path must stay on this origin when resolved, whatever it contains.
  const base = "https://cromdb.invalid";
  let resolved: URL;
  try {
    resolved = new URL(value, base);
  } catch {
    return "/";
  }
  return resolved.origin === base ? value : "/";
}

/**
 * Where to send the browser after login or logout: a path on this server,
 * or an absolute URL on one of the allowed origins (an app on another
 * address). Anything else (another site, "//host", "/\host", control
 * characters or spaces a browser would drop, a backslash anywhere, a user
 * name or password) becomes "/".
 */
export function safeReturnTo(value: unknown, allowedOrigins: readonly string[] = []): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_TO) {
    return "/";
  }
  if (value.startsWith("/")) {
    return safePath(value);
  }
  if (value.includes("\\") || /[\s\p{Cc}]/u.test(value) || allowedOrigins.length === 0) {
    return "/";
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "/";
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "" || url.password !== "") {
    return "/";
  }
  // As typed, the value must begin with exactly the listed origin and a
  // slash, so what the browser goes to is what was checked.
  const origin = url.origin;
  if (!allowedOrigins.includes(origin) || !value.startsWith(`${origin}/`)) {
    return "/";
  }
  return value;
}

/** The origin of the public URL, as a browser sends it in Origin. */
export function publicOrigin(publicUrl: string): string {
  return new URL(publicUrl).origin;
}

/**
 * Whether a state-changing request comes from the server's own pages, or
 * from an app on an allowed origin. A browser sends Origin on every non-GET
 * request it makes; it must be the public URL's origin or a listed one.
 * Without Origin, Sec-Fetch-Site must say same-origin ("same-site" is not
 * enough: an unlisted app on a neighbouring host sends that too). With
 * neither, the request is refused.
 */
export function originAllowed(
  headers: { origin?: string | undefined; secFetchSite?: string | undefined },
  expectedOrigin: string,
  allowedOrigins: readonly string[] = [],
): boolean {
  if (headers.origin !== undefined) {
    return headers.origin === expectedOrigin || allowedOrigins.includes(headers.origin);
  }
  return headers.secFetchSite === "same-origin";
}
