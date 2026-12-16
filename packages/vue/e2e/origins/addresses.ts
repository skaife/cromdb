// The addresses of the browser tests on two origins (playwright.origins.config.ts).
//
// app.cromdb.localhost and db.cromdb.localhost are one site
// (cromdb.localhost), so the browser sends the server's cookie with the
// app's calls. unlisted.cromdb.localhost is the same site, but not in the
// server's allowedOrigins. other.localhost is another site, listed: the
// browser sends it no cookie. Not app.localhost and db.localhost: localhost
// acts as a suffix, so those would be two sites.
//
// Both browsers are told these names are this machine (the projects'
// resolver rules), so no hosts file is needed, on Windows either.

import { fileURLToPath } from "node:url";

export const HOST_NAMES = ["app.cromdb.localhost", "db.cromdb.localhost", "unlisted.cromdb.localhost", "other.localhost"] as const;

export interface Origins {
  readonly scheme: "http" | "https";
  /** The fake login provider's port. */
  readonly providerPort: number;
  /** The server's public URL; it listens on 127.0.0.1 at its port. */
  readonly server: string;
  /** The test app, listed. */
  readonly app: string;
  /** The same app at an address of the same site that isn't listed. */
  readonly unlisted: string;
  /** The same app on another site, listed. */
  readonly otherSite: string;
}

function origins(scheme: "http" | "https", base: number): Origins {
  return {
    scheme,
    providerPort: base,
    server: `${scheme}://db.cromdb.localhost:${base + 1}`,
    app: `${scheme}://app.cromdb.localhost:${base + 2}`,
    unlisted: `${scheme}://unlisted.cromdb.localhost:${base + 2}`,
    otherSite: `${scheme}://other.localhost:${base + 2}`,
  };
}

export const ORIGINS = { http: origins("http", 5240), https: origins("https", 5250) } as const;

/**
 * For the server that joins (joining.spec.ts): its own provider, servers and
 * app. A, the server it joins, is reached by its IP address, so the servers
 * themselves never need the test's host names.
 */
export const JOINING = {
  providerPort: 5260,
  a: "http://127.0.0.1:5261",
  b: "http://db.cromdb.localhost:5262",
  app: "http://app.cromdb.localhost:5263",
} as const;

export const CERT_FILE = fileURLToPath(new URL("fixtures/test-only-cert.pem", import.meta.url));
export const KEY_FILE = fileURLToPath(new URL("fixtures/test-only-key.pem", import.meta.url));
