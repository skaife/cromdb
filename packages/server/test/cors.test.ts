// Web apps on other addresses (the allowedOrigins setting): the CORS answers,
// the write check, the CROSS_SITE answer, and coming back after login and
// logout. The server here is http://localhost:8080, so an app on
// http://localhost:5173 is the same site, and one on
// http://shop.example:3000 another site.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ALLOW_HEADERS, ALLOW_METHODS, EXPOSE_HEADERS, MAX_AGE_SECONDS } from "../src/http/cors.js";
import { fakeHarness, startTestServer, type LoginHarness, type TestBrowser, type TestServer } from "./harness.js";

const APP = "http://localhost:5173";
const OTHER_SITE = "http://shop.example:3000";
const UNLISTED = "http://localhost:4000";

let h: LoginHarness;
let t: TestServer;
let admin: TestBrowser;

beforeAll(async () => {
  h = await fakeHarness();
});
afterAll(() => h.close());

beforeEach(async () => {
  t = await startTestServer(h);
  admin = t.browser();
  expect((await admin.login(h, h.users.admin)).status).toBe(302);
});
afterEach(() => t.close());

async function saveOrigins(origins: readonly string[]) {
  const read = await admin.api("GET", "/api/v0/server/settings");
  return admin.api("PUT", "/api/v0/server/settings", { ...read.body.saved, allowedOrigins: origins }, { "if-match": read.headers.get("etag") ?? "" });
}

/** A request as the app's page sends it: Origin always, Sec-Fetch-Site as the browser would. */
function fromApp(browser: TestBrowser, origin: string, method: string, path: string, options: { body?: unknown; headers?: Record<string, string>; site?: string } = {}) {
  const site = options.site ?? (origin === OTHER_SITE ? "cross-site" : "same-site");
  return browser.request(path, {
    method,
    origin,
    headers: {
      origin,
      "sec-fetch-site": site,
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

function preflight(browser: TestBrowser, origin: string, method: string, path: string) {
  return browser.request(path, {
    method: "OPTIONS",
    origin,
    headers: { origin, "access-control-request-method": method, "access-control-request-headers": "content-type,if-match", "sec-fetch-site": "same-site" },
  });
}

function expectCors(response: Response, origin: string) {
  expect(response.headers.get("access-control-allow-origin")).toBe(origin);
  expect(response.headers.get("access-control-allow-credentials")).toBe("true");
  expect(response.headers.get("access-control-expose-headers")).toBe(EXPOSE_HEADERS);
  expect(response.headers.get("vary")).toBe("Origin");
}

function expectNoCors(response: Response) {
  for (const name of ["access-control-allow-origin", "access-control-allow-credentials", "access-control-expose-headers", "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age"]) {
    expect(response.headers.has(name), name).toBe(false);
  }
}

describe("the allowedOrigins setting", () => {
  it("is empty at first, saved in browser form, and in effect at once", async () => {
    const read = await admin.api("GET", "/api/v0/server/settings");
    expect(read.body.saved.allowedOrigins).toEqual([]);
    expect(read.body.restartKeys).not.toContain("allowedOrigins");
    const saved = await saveOrigins(["HTTP://LocalHost:5173/", OTHER_SITE]);
    expect(saved.status).toBe(200);
    expect(saved.body.saved.allowedOrigins).toEqual([APP, OTHER_SITE]);
    expect(saved.body.running.allowedOrigins).toEqual([APP, OTHER_SITE]);
    expectCors(await fromApp(admin, APP, "GET", "/api/v0/me"), APP);
  });

  it("comes with warnings for another site and for plain http off this machine", async () => {
    const saved = await saveOrigins([APP, OTHER_SITE]);
    expect(saved.body.allowedOriginWarnings.map((w: { origin: string; reason: string }) => `${w.origin} ${w.reason}`)).toEqual([`${OTHER_SITE} plainHttp`, `${OTHER_SITE} otherSite`]);
  });

  it("refuses a pattern, a path, a repeat, and the server's own address", async () => {
    for (const [origins, words] of [
      [["*"], "pattern"],
      [["https://*.example.org"], "pattern"],
      [["null"], "not an address"],
      [["https://app.example.org/app"], "no path"],
      [["ftp://app.example.org"], "https://"],
      [["https://user@app.example.org"], "user name"],
      [[APP, `${APP}/`], "twice"],
      [["http://localhost:8080"], "own address"],
    ] as const) {
      const refused = await saveOrigins(origins);
      expect(refused.status, origins.join(" ")).toBe(400);
      expect(refused.body.error.details.path).toBe(`/allowedOrigins/${origins.length - 1}`);
      expect(refused.body.error.message).toContain(words);
    }
    const tooMany = await saveOrigins(Array.from({ length: 51 }, (_, i) => `https://app${i}.example.org`));
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.details.path).toBe("/allowedOrigins");
    // The entry a problem is about, wherever it is in the list.
    const second = await saveOrigins([APP, "https://app.example.org/path", "https://b.example.org"]);
    expect(second.body.error.details.path).toBe("/allowedOrigins/1");
  });

  it("is kept as saved when a save leaves it out", async () => {
    await saveOrigins([APP]);
    const read = await admin.api("GET", "/api/v0/server/settings");
    const { allowedOrigins: _left, ...rest } = read.body.saved;
    const saved = await admin.api("PUT", "/api/v0/server/settings", { ...rest, serverName: "Renamed" }, { "if-match": read.headers.get("etag") ?? "" });
    expect(saved.status).toBe(200);
    expect(saved.body.saved.allowedOrigins).toEqual([APP]);
  });
});

describe("CORS for a listed app", () => {
  beforeEach(async () => {
    expect((await saveOrigins([APP, OTHER_SITE])).status).toBe(200);
  });

  it("answers a preflight with the methods, headers and max age", async () => {
    const answer = await preflight(admin, APP, "PUT", "/api/v0/databases/x/documents/y");
    expect(answer.status).toBe(204);
    expectCors(answer, APP);
    expect(answer.headers.get("access-control-allow-methods")).toBe(ALLOW_METHODS);
    expect(answer.headers.get("access-control-allow-headers")).toBe(ALLOW_HEADERS);
    expect(answer.headers.get("access-control-max-age")).toBe(String(MAX_AGE_SECONDS));
  });

  it("puts the headers on answers and errors alike", async () => {
    const me = await fromApp(admin, APP, "GET", "/api/v0/me");
    expect(me.status).toBe(200);
    expectCors(me, APP);
    const signedOut = t.browser();
    const unauthenticated = await fromApp(signedOut, APP, "GET", "/api/v0/me");
    expect(unauthenticated.status).toBe(401);
    expectCors(unauthenticated, APP);
    const missing = await fromApp(admin, APP, "GET", "/api/v0/nothing-here");
    expect(missing.status).toBe(404);
    expectCors(missing, APP);
    const notJson = await fromApp(admin, APP, "POST", "/api/v0/databases/x/documents", { body: "x", headers: { "content-type": "text/plain" } });
    expect(notJson.status).toBe(415);
    expectCors(notJson, APP);
    const tooLarge = await fromApp(admin, APP, "POST", "/api/v0/databases/x/documents", { body: { content: { a: "x".repeat(1024 * 1024) } } });
    expect(tooLarge.status).toBe(413);
    expectCors(tooLarge, APP);
  });

  it("lets the app read, create and save with If-Match, and see a stale version", async () => {
    const databaseId = (await admin.api("POST", "/api/v0/databases", { name: "Notes" })).body.databaseId as string;
    const created = await fromApp(admin, APP, "POST", `/api/v0/databases/${databaseId}/documents`, { body: { content: { title: "One" } } });
    expect(created.status).toBe(201);
    expectCors(created, APP);
    const id = JSON.parse(created.text).id as string;
    const etag = created.headers.get("etag") ?? "";
    const path = `/api/v0/databases/${databaseId}/documents/${id}`;
    const read = await fromApp(admin, APP, "GET", path);
    expect(read.status).toBe(200);
    expect(read.headers.get("etag")).toBe(etag);
    const saved = await fromApp(admin, APP, "PUT", path, { body: { content: { title: "Two" } }, headers: { "if-match": etag } });
    expect(saved.status).toBe(200);
    const stale = await fromApp(admin, APP, "PUT", path, { body: { content: { title: "Three" } }, headers: { "if-match": etag } });
    expect(stale.status).toBe(412);
    expectCors(stale, APP);
  });

  it("carries Retry-After on a 503, readable by the app", async () => {
    const databaseId = (await admin.api("POST", "/api/v0/databases", { name: "Held" })).body.databaseId as string;
    const { databases } = t.server;
    const restoring = databases.restoring.bind(databases);
    databases.restoring = (id: string, handle?: string) => id === databaseId || restoring(id, handle);
    const held = await fromApp(admin, APP, "POST", `/api/v0/databases/${databaseId}/documents`, { body: { content: {} } });
    expect(held.status).toBe(503);
    expect(JSON.parse(held.text).error.code).toBe("DATABASE_RESTORING");
    expect(held.headers.get("retry-after")).toBe("1");
    expectCors(held, APP);
  });

  it("answers a listed app on another site that sends no cookie with CROSS_SITE", async () => {
    const noCookie = t.browser();
    const answer = await fromApp(noCookie, OTHER_SITE, "GET", "/api/v0/me");
    expect(answer.status).toBe(401);
    expectCors(answer, OTHER_SITE);
    const body = JSON.parse(answer.text);
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.error.details).toEqual({ reason: "CROSS_SITE" });
    // The same app on the same site, signed out: an ordinary 401.
    const sameSite = await fromApp(noCookie, APP, "GET", "/api/v0/me");
    expect(JSON.parse(sameSite.text).error.details).toBeUndefined();
  });

  it("stops at once when the origin is taken off the list", async () => {
    expectCors(await fromApp(admin, APP, "GET", "/api/v0/me"), APP);
    await saveOrigins([OTHER_SITE]);
    const after = await fromApp(admin, APP, "GET", "/api/v0/me");
    expectNoCors(after);
    expect(after.headers.get("vary")).toBe("Origin");
    expect((await fromApp(admin, APP, "POST", "/auth/logout")).status).toBe(403);
  });
});

describe("what stays closed", () => {
  beforeEach(async () => {
    expect((await saveOrigins([APP])).status).toBe(200);
  });

  it("an unlisted origin gets no CORS headers, and its writes are refused", async () => {
    const read = await fromApp(admin, UNLISTED, "GET", "/api/v0/me");
    expectNoCors(read);
    expect(read.headers.get("vary")).toBe("Origin");
    const answer = await preflight(admin, UNLISTED, "POST", "/api/v0/databases/x/documents");
    expect(answer.status).toBe(204);
    expectNoCors(answer);
    const databaseId = (await admin.api("POST", "/api/v0/databases", { name: "Notes" })).body.databaseId as string;
    const write = await fromApp(admin, UNLISTED, "POST", `/api/v0/databases/${databaseId}/documents`, { body: { content: {} } });
    expect(write.status).toBe(403);
    expect(JSON.parse(write.text).error.code).toBe("BAD_ORIGIN");
    expectNoCors(write);
  });

  it("same-site alone, without Origin, is not enough", async () => {
    const databaseId = (await admin.api("POST", "/api/v0/databases", { name: "Notes" })).body.databaseId as string;
    const write = await admin.request(`/api/v0/databases/${databaseId}/documents`, {
      method: "POST",
      origin: null,
      headers: { "content-type": "application/json", "sec-fetch-site": "same-site" },
      body: JSON.stringify({ content: {} }),
    });
    expect(write.status).toBe(403);
  });

  it("the server-admin routes answer a listed app as an unlisted one, whatever the spelling of the path", async () => {
    for (const path of ["/api/v0/server/settings", "/api/v0/people", "/api/v0/server/status"]) {
      expectNoCors(await fromApp(admin, APP, "GET", path));
      expectNoCors(await preflight(admin, APP, "GET", path));
    }
    expectNoCors(await preflight(admin, APP, "PUT", "/api/v0/server/settings"));
    expectNoCors(await preflight(admin, APP, "POST", "/api/v0/server/restart"));
    // Express takes any case and a trailing slash: so does the CORS step.
    for (const path of ["/api/v0/server/settings/", "/API/V0/Server/Settings"]) {
      const cookie = `cromdb-session=${admin.cookie("cromdb-session") ?? ""}`;
      const read = await fetch(`${t.server.url}${path}`, { headers: { origin: APP, cookie } });
      expect(read.status, path).toBe(200);
      expectNoCors(read);
      const answer = await fetch(`${t.server.url}${path}`, { method: "OPTIONS", headers: { origin: APP, "access-control-request-method": "PUT" } });
      expectNoCors(answer);
    }
    // Making a database is for server admins; reading the list is for everyone.
    expectNoCors(await preflight(admin, APP, "POST", "/api/v0/databases"));
    expectCors(await fromApp(admin, APP, "GET", "/api/v0/databases"), APP);
    const read = await admin.api("GET", "/api/v0/server/settings");
    const save = await fromApp(admin, APP, "PUT", "/api/v0/server/settings", { body: { ...read.body.saved, allowedOrigins: [APP, UNLISTED] }, headers: { "if-match": read.headers.get("etag") ?? "" } });
    expect(save.status).toBe(403);
    expect(JSON.parse(save.text).error.code).toBe("BAD_ORIGIN");
    expectNoCors(save);
    const invite = await fromApp(admin, APP, "POST", "/api/v0/invitations", { body: { email: "x@example.com" } });
    expect(invite.status).toBe(403);
    expectNoCors(invite);
  });

  it("the routes other servers call and the admin UI's files are untouched", async () => {
    const peer = await fromApp(admin, APP, "GET", "/api/v0/peer/hello");
    expectNoCors(peer);
    expect(peer.headers.has("vary")).toBe(false);
    const page = await admin.request("/", { headers: { origin: APP } });
    expectNoCors(page);
  });
});

describe("coming back to the app", () => {
  beforeEach(async () => {
    expect((await saveOrigins([APP])).status).toBe(200);
  });

  it("after login, to an absolute URL on a listed origin only", async () => {
    const browser = t.browser();
    const back = await browser.login(h, h.users.admin, `${APP}/notes?x=1#top`);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe(`${APP}/notes?x=1#top`);
    const elsewhere = await t.browser().login(h, h.users.admin, `${UNLISTED}/notes`);
    expect(elsewhere.headers.get("location")).toBe("/");
  });

  it("after logout, through the login service and /auth/logged-out, once", async () => {
    const logout = await fromApp(admin, APP, "POST", `/auth/logout?returnTo=${encodeURIComponent(`${APP}/bye`)}`);
    expect(logout.status).toBe(303);
    const provider = new URL(logout.headers.get("location") ?? "");
    expect(provider.searchParams.get("post_logout_redirect_uri")).toBe("http://localhost:8080/auth/logged-out");
    const state = provider.searchParams.get("state") ?? "";
    expect(state).not.toBe("");
    expect((await fromApp(admin, APP, "GET", "/api/v0/me")).status).toBe(401);
    const browser = t.browser();
    const loggedOut = await browser.request(`/auth/logged-out?state=${encodeURIComponent(state)}`);
    expect(loggedOut.status).toBe(303);
    expect(loggedOut.headers.get("location")).toBe(`${APP}/bye`);
    // Once only, and nothing for a made-up state.
    expect((await browser.request(`/auth/logged-out?state=${encodeURIComponent(state)}`)).headers.get("location")).toBe("/");
    expect((await browser.request("/auth/logged-out?state=made-up")).headers.get("location")).toBe("/");
    expect((await browser.request("/auth/logged-out")).headers.get("location")).toBe("/");
  });

  it("not after logout to an unlisted origin, nor to one taken off the list on the way", async () => {
    const unlisted = await admin.request(`/auth/logout?returnTo=${encodeURIComponent(`${UNLISTED}/bye`)}`, { method: "POST" });
    expect(new URL(unlisted.headers.get("location") ?? "").searchParams.get("post_logout_redirect_uri")).toBe("http://localhost:8080/");
    expect((await admin.login(h, h.users.admin)).status).toBe(302);
    const logout = await fromApp(admin, APP, "POST", `/auth/logout?returnTo=${encodeURIComponent(`${APP}/bye`)}`);
    const state = new URL(logout.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const again = t.browser();
    expect((await again.login(h, h.users.admin)).status).toBe(302);
    const read = await again.api("GET", "/api/v0/server/settings");
    await again.api("PUT", "/api/v0/server/settings", { ...read.body.saved, allowedOrigins: [] }, { "if-match": read.headers.get("etag") ?? "" });
    expect((await t.browser().request(`/auth/logged-out?state=${encodeURIComponent(state)}`)).headers.get("location")).toBe("/");
  });

  it("a refused login offers the way back to the app", async () => {
    const browser = t.browser();
    const refused = await browser.login(h, h.users.uninvited, `${APP}/notes`);
    expect(refused.status).toBe(403);
    expect(refused.text).toContain(`<a href="${APP}/notes">Back to the app</a>`);
  });
});
