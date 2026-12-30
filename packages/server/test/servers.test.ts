// Servers of one deployment, in one test process: joining, the directory
// synced between them, links and their tokens, removing a server, and the
// directory's home. Each server has its own data directory and port; they
// share the fake login provider, so the same people log in on each.

import { copyFileSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.js";
import { fingerprint } from "../src/peers/keys.js";
import { scriptedIo, tempDir } from "./helpers.js";
import type { Route } from "../src/http/route.js";
import { PEER_ROUTES } from "../src/http/peer-routes.js";
import { SERVERS_ROUTES } from "../src/http/servers-routes.js";
import { nextRoundMs } from "../src/peers/peers.js";
import { fakeHarness, missingCoverage, ONLY_ON_FAULTS, setupOutput, startTestServer, type LoginHarness, type TestBrowser, type TestServer } from "./harness.js";

// Several servers syncing with each other: up to about 9 s for one test on
// a Windows runner, past the default 5 s.
vi.setConfig({ testTimeout: 60_000 });

let h: LoginHarness;
const started: TestServer[] = [];

beforeAll(async () => {
  h = await fakeHarness();
});
afterAll(() => h.close());
afterEach(async () => {
  for (const server of started.splice(0).reverse()) await server.close();
});

async function newServer(options: Parameters<typeof startTestServer>[1] = {}): Promise<TestServer> {
  const server = await startTestServer(h, options);
  started.push(server);
  return server;
}

async function adminOf(server: TestServer): Promise<TestBrowser> {
  const browser = server.browser();
  expect((await browser.login(h, h.users.admin)).status).toBe(302);
  return browser;
}

/** Waits until check passes, or fails after a while. */
async function until(check: () => boolean | Promise<boolean>, what: string, ms = 25_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A second server set up to join a's deployment, started, with its join request waiting on a. */
async function joining(a: TestServer, name: string, options: Parameters<typeof startTestServer>[1] = {}): Promise<TestServer> {
  const b = await newServer({ join: a.server.url, serverName: name, ...options });
  await until(() => b.server.joiner?.view().state === "waiting", `${name}'s request`);
  return b;
}

/** Approves every waiting join request on a, and waits for each joining server to finish. */
async function approveAll(a: TestServer, admin: TestBrowser, ...servers: TestServer[]): Promise<void> {
  const list = await admin.api("GET", "/api/v0/server/servers");
  for (const request of list.body.joinRequests) {
    const approved = await admin.api("POST", `/api/v0/server/join-requests/${request.requestId}/approve`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  }
  for (const server of servers) await server.server.joined;
}

/** A deployment of a and b, b joined through a. */
async function pair(): Promise<{ a: TestServer; b: TestServer; adminA: TestBrowser; adminB: TestBrowser }> {
  const a = await newServer({ serverName: "Alpha" });
  const adminA = await adminOf(a);
  const b = await joining(a, "Beta");
  await approveAll(a, adminA, b);
  const adminB = await adminOf(b);
  return { a, b, adminA, adminB };
}

const syncNow = (browser: TestBrowser, serverId: string) => browser.api("POST", `/api/v0/server/servers/${serverId}/sync`);

describe("joining a deployment", () => {
  it("shows both fingerprints on both servers, and joins once a server admin approves", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta");
    const aFingerprint = a.server.peers.fingerprint;

    // Setup said both fingerprints; the waiting screen shows them, without a login.
    const lines = setupOutput.get(b.dataDir) ?? [];
    expect(lines).toContain(`Alpha's fingerprint: ${aFingerprint}`);
    const bFingerprint = /^This server's key fingerprint: (.+)$/.exec(lines.find((line) => line.startsWith("This server's key fingerprint")) ?? "")?.[1];
    expect(bFingerprint).toMatch(/^([0-9A-F]{4} ){7}[0-9A-F]{4}$/);
    const screen = await b.browser().api("GET", "/api/v0/server/joining");
    expect(screen.status).toBe(200);
    expect(screen.body).toMatchObject({
      state: "waiting",
      server: { name: "Beta", fingerprint: bFingerprint },
      joining: { address: a.server.url, name: "Alpha", fingerprint: aFingerprint },
      reason: null,
    });
    expect(b.logs.some((line) => line.includes(`fingerprint ${aFingerprint}`))).toBe(true);

    // On a, the request with b's fingerprint, and a's own.
    const list = await adminA.api("GET", "/api/v0/server/servers");
    expect(list.body.fingerprint).toBe(aFingerprint);
    expect(list.body.joinRequests).toEqual([
      expect.objectContaining({ name: "Beta", fingerprint: bFingerprint, version: list.body.servers[0].version, versionDiffers: false }),
    ]);
    expect(a.logs.some((line) => line.includes(`fingerprint ${bFingerprint}: waiting for a server admin`))).toBe(true);

    await approveAll(a, adminA, b);
    expect(b.server.joining).toBe(false);
    expect((await b.browser().api("GET", "/api/v0/server/joining")).status).toBe(404);

    // Everyone invited on a logs in on b; both list both servers, a the directory's home.
    const adminB = await adminOf(b);
    const onB = await adminB.api("GET", "/api/v0/server/servers");
    expect(onB.body.servers.map((server: { name: string; self: boolean; directoryHome: boolean }) => [server.name, server.self, server.directoryHome])).toEqual([
      ["Beta", true, false],
      ["Alpha", false, true],
    ]);
    expect(onB.body.directoryHome).toMatchObject({ home: a.server.peers.serverId, state: "elsewhere", kind: "start" });
    const alpha = onB.body.servers[1];
    expect(alpha.fingerprint).toBe(aFingerprint);
    expect(alpha.links).toEqual([expect.objectContaining({ runner: b.server.peers.serverId, peer: a.server.peers.serverId, status: "active", runHere: true, plainHttp: false })]);
    expect(b.server.peers.fingerprint).toBe(bFingerprint);
    expect(fingerprint(b.server.peers.publicKey)).toBe(bFingerprint);
  });

  it("syncs the directory both ways: invited on one server, admitted on the other", async () => {
    const { a, b, adminA, adminB } = await pair();
    const invited = await adminA.api("POST", "/api/v0/invitations", { email: h.users.invited.email });
    expect(invited.status).toBe(201);
    const round = await syncNow(adminB, a.server.peers.serverId);
    expect(round.status).toBe(200);
    expect(round.body).toMatchObject({ reachable: true, error: null, received: expect.any(Number) });
    expect(round.body.received).toBeGreaterThan(0);

    const ivy = b.browser();
    expect((await ivy.login(h, h.users.invited)).status).toBe(302);
    expect(b.server.directory.index.get(invited.body.personId)?.person.status).toBe("active");
    const back = await syncNow(adminB, a.server.peers.serverId);
    expect(back.body.sent).toBeGreaterThan(0);
    await until(() => a.server.directory.index.get(invited.body.personId)?.person.status === "active", "the admission on a");
    expect(b.logs.some((line) => /^Synced with Alpha: the directory, \d+ changes? in, \d+ out/.test(line))).toBe(true);
  });
});

describe("join requests", () => {
  it("refused: the joining server stops asking and says so, until join-again", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta");
    const [request] = (await adminA.api("GET", "/api/v0/server/servers")).body.joinRequests;
    const refused = await adminA.api("POST", `/api/v0/server/join-requests/${request.requestId}/refuse`);
    expect(refused.status).toBe(200);
    expect(refused.body.joinRequests).toEqual([]);
    await until(() => b.server.joiner?.view().state === "refused", "the refusal on b");
    expect((await b.browser().api("GET", "/api/v0/server/joining")).body).toMatchObject({ state: "refused", reason: "Refused by Alpha", lastError: null });
    expect(b.logs).toContain("Join refused: Refused by Alpha");
    // Asking again is for the console, with the server stopped.
    await b.restart(async () => {
      const io = scriptedIo();
      expect(await main(["join-again", "--data", b.dataDir], io)).toBe(0);
      expect(io.lines).toEqual([`The server asks ${a.server.url} to join its deployment when it starts.`]);
    });
    await until(() => b.server.joiner?.view().state === "waiting", "a new request");
    expect((await adminA.api("GET", "/api/v0/server/servers")).body.joinRequests).toHaveLength(1);
    await approveAll(a, adminA, b);
    const done = scriptedIo();
    await b.restart(async () => {
      expect(await main(["join-again", "--data", b.dataDir], done)).toBe(1);
    });
    expect(done.errors).toEqual(["This server isn't joining a deployment: it has joined one, or was set up as a new one."]);
  });

  it("expire after a day undecided, and the joining server asks again", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const b = await joining(a, "Beta");
    const [first] = await a.server.peers.pendingJoins();
    a.clockMs = 25 * 60 * 60 * 1000;
    b.clockMs = a.clockMs;
    await until(async () => {
      const requests = await a.server.peers.pendingJoins();
      return requests.length === 1 && requests[0]?.requestId !== first?.requestId;
    }, "a new request");
    expect(a.logs).toContain(`Join request from Beta (${first?.serverId}) expired: nobody decided in 24 hours`);
  });

  it("take one request per server: a second replaces the first", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta");
    await b.restart(async () => {
      expect(await main(["join-again", "--data", b.dataDir], scriptedIo())).toBe(0);
    });
    await until(() => b.server.joiner?.view().state === "waiting", "the second request");
    expect((await adminA.api("GET", "/api/v0/server/servers")).body.joinRequests).toHaveLength(1);
  });

  it("are refused for another login provider, a server already in the deployment, or one removed from it", async () => {
    const { a, b, adminA } = await pair();
    const { signed } = await import("../src/peers/client.js");
    const { newKeyPair } = await import("../src/peers/keys.js");
    const ask = async (serverId: string, issuer: string) => {
      const keys = newKeyPair();
      const body = signed(keys.privateKey, { serverId, name: "Gamma", publicUrl: "http://localhost:8082", publicKey: keys.publicKey, version: "0.6.0", levels: { min: 4, max: 4 }, issuer }, new Date());
      return a.browser().api("POST", "/api/v0/peer/join", body);
    };
    const other = await ask("gamma-id", h.otherIssuer);
    expect(other.status).toBe(409);
    expect(other.body.error).toMatchObject({ code: "JOIN_REFUSED", details: { reason: "issuer" } });
    const member = await ask(b.server.peers.serverId, h.issuer);
    expect(member.body.error).toMatchObject({ code: "JOIN_REFUSED", details: { reason: "member" } });
    const level = await (async () => {
      const keys = newKeyPair();
      const body = signed(keys.privateKey, { serverId: "delta", name: "Delta", publicUrl: "http://localhost:8083", publicKey: keys.publicKey, version: "9.0.0", levels: { min: 9, max: 9 }, issuer: h.issuer }, new Date());
      return a.browser().api("POST", "/api/v0/peer/join", body);
    })();
    expect(level.body.error).toMatchObject({ code: "JOIN_REFUSED", details: { reason: "level" } });
    expect(level.body.error.message).toContain("upgrade this server");
    expect((await adminA.api("POST", `/api/v0/server/servers/${b.server.peers.serverId}/remove`)).status).toBe(200);
    const removed = await ask(b.server.peers.serverId, h.issuer);
    expect(removed.body.error).toMatchObject({ code: "JOIN_REFUSED", details: { reason: "removed" } });
  });

  it("must be signed with the key they carry, once, at about this server's time", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const { signed } = await import("../src/peers/client.js");
    const { newKeyPair } = await import("../src/peers/keys.js");
    const keys = newKeyPair();
    const other = newKeyPair();
    const payload = { serverId: "x", name: "X", publicUrl: "http://localhost:8082", publicKey: keys.publicKey, version: "0.6.0", levels: { min: 4, max: 4 }, issuer: h.issuer };
    const wrongKey = signed(other.privateKey, payload, new Date());
    expect((await a.browser().api("POST", "/api/v0/peer/join", wrongKey)).body.error.code).toBe("PEER_UNAUTHENTICATED");
    const old = signed(keys.privateKey, payload, new Date(Date.now() - 10 * 60 * 1000));
    expect((await a.browser().api("POST", "/api/v0/peer/join", old)).body.error.code).toBe("PEER_UNAUTHENTICATED");
    const good = signed(keys.privateKey, payload, new Date());
    expect((await a.browser().api("POST", "/api/v0/peer/join", good)).status).toBe(202);
    const replay = await a.browser().api("POST", "/api/v0/peer/join", good);
    expect(replay.status).toBe(401);
    expect(replay.body.error.message).toBe("The request was already used");
    const changed = { ...good, payload: { ...good.payload, name: "Mallory" } };
    expect((await a.browser().api("POST", "/api/v0/peer/join", changed)).body.error.code).toBe("PEER_UNAUTHENTICATED");
  });

  it("are limited per address, and at most 20 wait, the oldest expiring first", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const { signed } = await import("../src/peers/client.js");
    const { newKeyPair } = await import("../src/peers/keys.js");
    const ask = (i: number) => {
      const keys = newKeyPair();
      const payload = { serverId: `server-${i}`, name: `Server ${i}`, publicUrl: `http://localhost:${9000 + i}`, publicKey: keys.publicKey, version: "0.6.0", levels: { min: 4, max: 4 }, issuer: h.issuer };
      return a.browser().api("POST", "/api/v0/peer/join", signed(keys.privateKey, payload, new Date(Date.now() + a.clockMs)));
    };
    for (let i = 0; i < 10; i++) expect((await ask(i)).status).toBe(202);
    const limited = await ask(10);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("RATE_LIMITED");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    for (let round = 1; round <= 2; round++) {
      a.clockMs = round * 61_000;
      for (let i = round * 10; i < round * 10 + 10; i++) expect((await ask(i)).status, `request ${i}`).toBe(202);
    }
    const names = (await adminA.api("GET", "/api/v0/server/servers")).body.joinRequests.map((request: { name: string }) => request.name);
    expect(names).toHaveLength(20);
    expect(names).not.toContain("Server 0");
    expect(names).toContain("Server 29");
    expect(a.logs.filter((line) => line.endsWith("expired: more than 20 were waiting"))).toHaveLength(10);
  });

  it("while it waits, the joining server answers only its waiting screen", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const b = await joining(a, "Beta");
    const { ROUTES } = await import("../src/http/routes.js");
    const { JOINING_ROUTES } = await import("../src/http/route.js");
    const browser = b.browser();
    for (const route of ROUTES) {
      const path = route.path.replace(/\{[A-Za-z]+\}/g, "x");
      const response = await browser.request(path, { method: route.method.toUpperCase(), headers: { "content-type": "application/json" }, ...(route.method === "get" ? {} : { body: "{}" }) });
      if (JOINING_ROUTES.includes(route.operationId)) {
        expect(response.status, route.operationId).toBeLessThan(500);
      } else {
        expect(response.status, route.operationId).toBe(503);
        expect(JSON.parse(response.text).error.code).toBe("JOINING");
        expect(response.headers.get("retry-after")).toBe("5");
      }
    }
    // The admin UI still loads, and shows the waiting screen.
    expect((await browser.request("/")).status).toBe(200);
  });
});

describe("the directory across servers", () => {
  it("ends a person's sessions on every server once their disabling arrives", async () => {
    const { a, b, adminA, adminB } = await pair();
    const invited = await adminA.api("POST", "/api/v0/invitations", { email: h.users.invited.email });
    await syncNow(adminB, a.server.peers.serverId);
    const ivyOnA = a.browser();
    expect((await ivyOnA.login(h, h.users.invited)).status).toBe(302);
    await syncNow(adminB, a.server.peers.serverId);
    const person = await adminB.api("GET", `/api/v0/people/${invited.body.personId}/details`);
    expect(person.body.status).toBe("active");
    const disabled = await adminB.api("POST", `/api/v0/people/${invited.body.personId}/disable`, undefined, { "if-match": person.headers.get("etag") ?? "" });
    expect(disabled.status).toBe(200);
    expect((await ivyOnA.api("GET", "/api/v0/me")).status).toBe(200);
    await syncNow(adminB, a.server.peers.serverId);
    await until(async () => (await ivyOnA.api("GET", "/api/v0/me")).status === 401, "the session's end on a");
    expect(a.logs).toContain(`Person ${invited.body.personId} is disabled (changed on another server); 1 session ended`);
  });

  it("merges two invitations of one email made on two servers at once, on the directory's home", async () => {
    const { a, b, adminA, adminB } = await pair();
    const onA = await adminA.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const onB = await adminB.api("POST", "/api/v0/invitations", { email: "pat@example.com", serverAdmin: true });
    expect([onA.status, onB.status]).toEqual([201, 201]);
    await syncNow(adminB, a.server.peers.serverId);
    // a, the directory's home, merged them as the push arrived: the older stays, with b's newer field.
    await until(() => a.server.directory.index.byEmail("pat@example.com").length === 1, "the merge on a");
    expect(a.server.directory.index.get(onA.body.personId)?.person.serverAdmin).toBe(true);
    expect(a.logs).toContain(`Merged two invitations of pat@example.com: ${onB.body.personId} into ${onA.body.personId}`);
    await syncNow(adminB, a.server.peers.serverId);
    expect(b.server.directory.index.byEmail("pat@example.com").map((entry) => entry.person.personId)).toEqual([onA.body.personId]);
    // b isn't the home: it never merges on its own.
    expect(b.logs.some((line) => line.startsWith("Merged two invitations"))).toBe(false);
  });

  it("resolves the directory's conflicts only on its home; the others merge as they read", async () => {
    const { a, b, adminA, adminB } = await pair();
    const invited = await adminA.api("POST", "/api/v0/invitations", { email: h.users.invited.email });
    await syncNow(adminB, a.server.peers.serverId);
    const id = invited.body.personId;
    const etagA = (await adminA.api("GET", `/api/v0/people/${id}/details`)).headers.get("etag") ?? "";
    const etagB = (await adminB.api("GET", `/api/v0/people/${id}/details`)).headers.get("etag") ?? "";
    // Both change Ivy before either sees the other's change: admin on b, disabled on a.
    expect((await adminB.api("PUT", `/api/v0/people/${id}/server-admin`, { serverAdmin: true }, { "if-match": etagB })).status).toBe(200);
    expect((await adminA.api("DELETE", `/api/v0/invitations/${id}`, undefined, { "if-match": etagA })).status).toBe(200);
    await syncNow(adminB, a.server.peers.serverId);
    await until(() => a.server.directory.index.get(id)?.conflictVersion === null, "a resolving the conflict");
    expect(a.server.directory.index.get(id)?.person).toMatchObject({ status: "disabled", serverAdmin: true });
    expect(a.logs.some((line) => /^Resolved \d+ directory conflicts? as the directory's home$/.test(line))).toBe(true);
    await syncNow(adminB, a.server.peers.serverId);
    expect(b.server.directory.index.get(id)).toMatchObject({ conflictVersion: null, person: { status: "disabled", serverAdmin: true } });
  });
});

/** a, b and c, b and c joined through a; b runs links to a and to c. */
async function trio() {
  const a = await newServer({ serverName: "Alpha" });
  const adminA = await adminOf(a);
  const b = await joining(a, "Beta");
  await approveAll(a, adminA, b);
  const c = await joining(a, "Gamma");
  await approveAll(a, adminA, c);
  const adminB = await adminOf(b);
  const adminC = await adminOf(c);
  // b learns of c from a, then links to it.
  await syncNow(adminB, a.server.peers.serverId);
  const linked = await adminB.api("POST", `/api/v0/server/servers/${c.server.peers.serverId}/link`, { address: c.server.url });
  expect(linked.status, JSON.stringify(linked.body)).toBe(200);
  expect(linked.body).toMatchObject({ reachable: true, error: null });
  return { a, b, c, adminA, adminB, adminC, ids: { a: a.server.peers.serverId, b: b.server.peers.serverId, c: c.server.peers.serverId } };
}

describe("links", () => {
  it("are set up by the server that runs them, revoked by the other, and set up again", async () => {
    const { b, c, adminB, adminC, ids } = await trio();
    const onC = (await adminC.api("GET", "/api/v0/server/servers")).body;
    const beta = onC.servers.find((server: { serverId: string }) => server.serverId === ids.b);
    expect(beta.links).toEqual([expect.objectContaining({ runner: ids.b, peer: ids.c, status: "active", runHere: false, sync: null })]);
    const sync = await syncNow(adminC, ids.b);
    expect(sync.status).toBe(409);
    expect(sync.body.error).toMatchObject({ code: "NOT_RUNNER", details: { runner: ids.b } });

    const revoked = await adminC.api("POST", `/api/v0/server/links/${beta.links[0].linkId}/revoke`);
    expect(revoked.status).toBe(200);
    const refused = await syncNow(adminB, ids.c);
    expect(refused.body).toMatchObject({ reachable: true, error: { failure: "revoked", code: "PEER_REVOKED" } });
    expect(b.logs.some((line) => line.startsWith("Sync with Gamma failed: This link was revoked"))).toBe(true);
    // Revoking it again changes nothing; a link this server isn't the peer of is no link to revoke here.
    expect((await adminC.api("POST", `/api/v0/server/links/${beta.links[0].linkId}/revoke`)).status).toBe(200);
    expect((await adminC.api("POST", "/api/v0/server/links/nothing/revoke")).status).toBe(404);

    const again = await adminB.api("POST", `/api/v0/server/servers/${ids.c}/link`, { address: c.server.url });
    expect(again.body).toMatchObject({ reachable: true, error: null });
    const after = (await adminB.api("GET", "/api/v0/server/servers")).body.servers.find((server: { serverId: string }) => server.serverId === ids.c);
    expect(after.links).toEqual([expect.objectContaining({ status: "active", runHere: true, sync: expect.objectContaining({ error: null }) })]);
  });

  it("can't be made to this server, to a removed one, or to one that can't be reached", async () => {
    const { a, b, adminB, ids } = await trio();
    expect((await adminB.api("POST", `/api/v0/server/servers/${ids.b}/link`, {})).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminB.api("POST", "/api/v0/server/servers/nobody/link", {})).status).toBe(404);
    const unreachable = await adminB.api("POST", `/api/v0/server/servers/${ids.a}/link`, { address: "http://127.0.0.1:9" });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body.error.code).toBe("PEER_UNREACHABLE");
    expect((await adminB.api("POST", `/api/v0/server/servers/${ids.c}/remove`)).status).toBe(200);
    expect((await adminB.api("POST", `/api/v0/server/servers/${ids.c}/link`, {})).body.error.code).toBe("SERVER_REMOVED");
  });

  it("get a new token after 30 days; the old one works 10 minutes more", async () => {
    const { a, b, ids } = await pair().then(async (p) => ({ ...p, ids: { a: p.a.server.peers.serverId } }));
    const before = b.server.peers.runLinks()[0];
    b.clockMs = 31 * 24 * 60 * 60 * 1000;
    const status = await b.server.peers.syncNow(ids.a);
    expect(status.error).toBeNull();
    const after = b.server.peers.runLinks()[0];
    expect(after?.token).not.toBe(before?.token);
    expect(b.logs).toContain("New token for the link to Alpha");
    const old = () => fetch(`${a.server.url}/api/v0/peer/status`, { headers: { authorization: `Bearer ${before?.token}` } });
    expect((await old()).status).toBe(200);
    a.clockMs = 11 * 60 * 1000;
    expect((await old()).status).toBe(401);
    expect((await b.server.peers.syncNow(ids.a)).error).toBeNull();
  });

  it("show a proxy that refuses large bodies as that, not as a vague failure", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    let proxyRefuses = false;
    const b = await joining(a, "Beta", {
      peerFetch: async (input, init) => {
        if (proxyRefuses && String(input).includes("/api/v0/peer/sync/")) {
          return new Response("<html><body>413 Request Entity Too Large</body></html>", { status: 413, headers: { "content-type": "text/html" } });
        }
        return fetch(input, init);
      },
    });
    await approveAll(a, adminA, b);
    proxyRefuses = true;
    const status = await b.server.peers.syncNow(a.server.peers.serverId);
    expect(status.error).toMatchObject({ failure: "tooLarge" });
    expect(status.error?.message).toContain("Let it pass bodies up to 32 MB under /api/v0/peer/");
  });
});

describe("the routes other servers call", () => {
  it("need a link's token, limit failed checks per address, and never read cookies", async () => {
    const { a, b } = await pair();
    const call = (headers: Record<string, string>) => a.browser().request("/api/v0/peer/status", { headers });
    expect((await call({})).status).toBe(401);
    expect(JSON.parse((await call({ authorization: "Bearer nonsense" })).text).error.code).toBe("PEER_UNAUTHENTICATED");
    const token = b.server.peers.runLinks()[0]?.token ?? "";
    const wrong = `${token.slice(0, -4)}AAAA`;
    expect(JSON.parse((await call({ authorization: `Bearer ${wrong}` })).text).error.message).toBe("The link token is wrong");
    const good = await call({ authorization: `Bearer ${token}` });
    expect(good.status).toBe(200);
    expect(JSON.parse(good.text)).toMatchObject({ serverId: a.server.peers.serverId, version: expect.any(String) });
    for (let i = 0; i < 7; i++) await call({});
    const limited = await call({ authorization: `Bearer ${token}` });
    expect(limited.status).toBe(429);
    expect(JSON.parse(limited.text).error.code).toBe("RATE_LIMITED");
    a.clockMs = 61_000;
    expect((await call({ authorization: `Bearer ${token}` })).status).toBe(200);
    // A session cookie is no way in.
    const admin = await adminOf(a);
    const viaCookie = await admin.request("/api/v0/peer/status");
    expect(viaCookie.status).toBe(401);
  });

  it("sync only the directory, and only after a hello on that link", async () => {
    const { a, b } = await pair();
    const token = b.server.peers.runLinks()[0]?.token ?? "";
    const directoryId = b.server.serverDb.identity.directoryDatabaseId;
    const post = (path: string, body: unknown) =>
      a.browser().request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    const other = await post("/api/v0/peer/sync/another-db/position", { sourceInstanceId: "x" });
    expect(other.status).toBe(404);
    a.clockMs = 11 * 60 * 1000;
    const noHello = await post(`/api/v0/peer/sync/${directoryId}/position`, { sourceInstanceId: "x" });
    expect(noHello.status).toBe(409);
    expect(JSON.parse(noHello.text).error).toMatchObject({ code: "SYNC_REFUSED", details: { code: "NO_HELLO" } });
    for (const [what, body] of [
      ["export", { since: 0, limit: 10 }],
      ["apply", { batch: {} }],
    ] as const) {
      const refused = await post(`/api/v0/peer/sync/${directoryId}/${what}`, body);
      expect(JSON.parse(refused.text).error.details.code, what).toBe("NO_HELLO");
    }
    const badHello = await post(`/api/v0/peer/sync/${directoryId}/hello`, { hello: { protocol: 1 } });
    expect(badHello.status).toBe(409);
    expect(JSON.parse(badHello.text).error.details.code).toBe("INVALID_HANDSHAKE");
  });
});

describe("removing a server", () => {
  it("revokes its links everywhere and retires its replica, so what it writes stays on it", async () => {
    const { a, b, c, adminA, adminB, ids } = await trio();
    const removed = await adminA.api("POST", `/api/v0/server/servers/${ids.b}/remove`);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ directoryHome: false, server: { serverId: ids.b, removed: { by: expect.any(String), on: ids.a } } });
    expect(a.logs.some((line) => line.startsWith("Beta (") && line.includes("removed from the deployment by"))).toBe(true);
    // Removing it again changes nothing; removing this server isn't possible here.
    expect((await adminA.api("POST", `/api/v0/server/servers/${ids.b}/remove`)).status).toBe(200);
    expect((await adminA.api("POST", `/api/v0/server/servers/${ids.a}/remove`)).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminA.api("POST", "/api/v0/server/servers/nobody/remove")).status).toBe(404);

    // b writes; a refuses it at once, c once the removal reached it.
    expect((await adminB.api("POST", "/api/v0/invitations", { email: "late@example.com" })).status).toBe(201);
    expect((await syncNow(adminB, ids.a)).body.error).toMatchObject({ failure: "revoked" });
    const cOnA = await c.server.peers.syncNow(ids.a);
    expect(cOnA.error).toBeNull();
    expect(c.server.deployment.server(ids.b)?.removed).not.toBeNull();
    expect((await syncNow(adminB, ids.c)).body.error).toMatchObject({ failure: "revoked" });
    expect(a.server.directory.index.byEmail("late@example.com")).toEqual([]);
    expect(c.server.directory.index.byEmail("late@example.com")).toEqual([]);
    // Shown as removed everywhere, and it can't remove anything itself any more once it knows.
    const onC = (await (await adminOf(c)).api("GET", "/api/v0/server/servers")).body;
    expect(onC.servers.find((server: { serverId: string }) => server.serverId === ids.b).removed).toMatchObject({ on: ids.a });
  });

  it("even with a token left, a removed server's changes are refused by the database", async () => {
    const { a, b, adminA, ids } = await trio();
    const token = b.server.peers.runLinks().find((link) => link.peer === ids.a)?.token ?? "";
    // Retired on a, but a doesn't know b is removed: only the engine stands in the way.
    const instance = a.server.deployment.server(ids.b)?.directoryInstanceId ?? "";
    await a.server.databases.driver.call("replicas.retire", { handle: a.server.deployment.handleForTests, principal: { id: "cromdb-server" }, instanceId: instance });
    const round = await b.server.peers.syncNow(ids.a);
    expect(round.error).toMatchObject({ failure: "refused", code: "SYNC_REFUSED" });
    void adminA;
    void token;
  });
});

const homeOf = async (browser: TestBrowser) => (await browser.api("GET", "/api/v0/server/servers")).body.directoryHome;

describe("the directory's home", () => {
  it("moves when its home hands it over: the old home stops at once, the new one starts when the change arrives", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    expect(await homeOf(adminA)).toMatchObject({ home: ids.a, state: "home", kind: "start", generation: 1 });
    expect((await adminB.api("POST", "/api/v0/server/directory-home/move", { serverId: ids.a })).body.error.code).toBe("NOT_HOME");
    expect((await adminA.api("POST", "/api/v0/server/directory-home/move", { serverId: ids.a })).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminA.api("POST", "/api/v0/server/directory-home/move", { serverId: "nobody" })).status).toBe(404);
    const moved = await adminA.api("POST", "/api/v0/server/directory-home/move", { serverId: ids.b });
    expect(moved.status).toBe(200);
    expect(moved.body.directoryHome).toMatchObject({ home: ids.b, state: "elsewhere", kind: "move", generation: 2, homeRemoved: false });
    expect(await homeOf(adminB)).toMatchObject({ home: ids.a, state: "elsewhere" });
    await syncNow(adminB, ids.a);
    expect(await homeOf(adminB)).toMatchObject({ home: ids.b, state: "home", kind: "move" });
    // The housekeeping is the new home's now.
    await adminA.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    await adminB.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    await syncNow(adminB, ids.a);
    await until(() => b.server.directory.index.byEmail("pat@example.com").length === 1, "the merge on b");
    expect(b.logs.some((line) => line.startsWith("Merged two invitations of pat@example.com"))).toBe(true);
    expect(a.logs.some((line) => line.startsWith("Merged two invitations"))).toBe(false);
  });

  it("is taken over only once its server is removed, and only after every other server acknowledges it", async () => {
    const { a, b, c, adminA, adminB, adminC, ids } = await trio();
    expect((await adminB.api("POST", "/api/v0/server/directory-home/take-over")).body.error.code).toBe("HOME_NOT_REMOVED");
    expect((await adminA.api("POST", "/api/v0/server/directory-home/take-over")).body.error.code).toBe("NOT_ALLOWED");
    const removed = await adminB.api("POST", `/api/v0/server/servers/${ids.a}/remove`);
    expect(removed.body.directoryHome).toBe(true);
    expect(await homeOf(adminB)).toMatchObject({ home: ids.a, state: "elsewhere", homeRemoved: true });
    const taken = await adminB.api("POST", "/api/v0/server/directory-home/take-over");
    expect(taken.status).toBe(200);
    expect(taken.body.directoryHome).toMatchObject({ home: ids.b, state: "pending", kind: "takeover", generation: 2, waitingFor: [ids.c] });
    expect((await adminB.api("POST", "/api/v0/server/directory-home/take-over")).body.error.code).toBe("NOT_ALLOWED");
    // c learns of it, acknowledges it, and b, learning that, confirms.
    await syncNow(adminB, ids.c);
    await until(async () => {
      await syncNow(adminB, ids.c);
      return (await homeOf(adminB)).state === "home";
    }, "the confirmation on b");
    expect(await homeOf(adminB)).toMatchObject({ home: ids.b, kind: "confirm", generation: 3 });
    expect(b.logs.some((line) => line.startsWith("This server is the directory's home now: every other server acknowledged the takeover"))).toBe(true);
    await syncNow(adminB, ids.c);
    expect(await homeOf(adminC)).toMatchObject({ home: ids.b, state: "elsewhere", kind: "confirm" });
    expect((await adminB.api("POST", "/api/v0/server/directory-home/confirm")).body.error.code).toBe("NOT_ALLOWED");
    void a;
    void c;
  });

  it("goes to the earlier of two takeovers made at once, on every server, and the other never acts as the home", async () => {
    const { b, c, adminB, adminC, ids } = await trio();
    await adminB.api("POST", `/api/v0/server/servers/${ids.a}/remove`);
    await syncNow(adminB, ids.c);
    expect(await homeOf(adminC)).toMatchObject({ home: ids.a, homeRemoved: true });
    // Both take it over before either sees the other's.
    expect((await adminB.api("POST", "/api/v0/server/directory-home/take-over")).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await adminC.api("POST", "/api/v0/server/directory-home/take-over")).status).toBe(200);
    expect(await homeOf(adminC)).toMatchObject({ home: ids.c, state: "pending", waitingFor: [ids.b] });
    await until(async () => {
      await syncNow(adminB, ids.c);
      return (await homeOf(adminB)).state === "home";
    }, "b winning");
    await syncNow(adminB, ids.c);
    expect(await homeOf(adminB)).toMatchObject({ home: ids.b, state: "home", kind: "confirm" });
    expect(await homeOf(adminC)).toMatchObject({ home: ids.b, state: "lost", kind: "confirm" });
    expect(c.logs.some((line) => line.startsWith("This server is the directory's home"))).toBe(false);
    expect(c.logs.some((line) => line.startsWith("Resolved"))).toBe(false);
    // The two records conflicted; the winner resolved it, so both read one record now.
    expect(b.server.deployment.conflicts).toBe(0);
    await syncNow(adminB, ids.c);
    expect(c.server.deployment.conflicts).toBe(0);
  });

  it("can be made this server's without waiting, by a server admin, logged", async () => {
    const { b, adminB, ids } = await trio();
    await adminB.api("POST", `/api/v0/server/servers/${ids.a}/remove`);
    await adminB.api("POST", "/api/v0/server/directory-home/take-over");
    expect(await homeOf(adminB)).toMatchObject({ state: "pending", waitingFor: [ids.c] });
    const now = await adminB.api("POST", "/api/v0/server/directory-home/confirm");
    expect(now.status).toBe(200);
    expect(now.body.directoryHome).toMatchObject({ home: ids.b, state: "home", kind: "confirm" });
    expect(b.logs.some((line) => /made this server the directory's home without waiting \(generation 3\); it had not been acknowledged by Gamma$/.test(line))).toBe(true);
  });
});

describe("what the new routes refuse", () => {
  const ROUTES_HERE = [...SERVERS_ROUTES, ...PEER_ROUTES];
  const example = (route: Route): unknown => {
    switch (route.operationId) {
      case "linkServer":
        return {};
      case "moveDirectoryHome":
      case "addDatabaseToServer":
      case "removeDatabaseFromServer":
      case "moveDatabaseHome":
        return { serverId: "x" };
      case "peerDeliverTicket":
        return { databaseId: "x", ticket: {} };
      case "peerRequestTicket":
        return { databaseId: "x" };
      case "peerHello":
        return { hello: {} };
      case "peerExport":
        return { since: 0, limit: 10 };
      case "peerPosition":
        return { sourceInstanceId: "x" };
      case "peerApply":
        return { batch: {} };
      case "peerJoin":
        return { payload: { serverId: "x", name: "x", publicUrl: "x", publicKey: "x", version: "x", levels: { min: 1, max: 1 }, issuer: "x", at: new Date().toISOString(), nonce: "x".repeat(16) }, signature: "x" };
      case "peerJoinStatus":
        return { payload: { requestId: "x", serverId: "x", at: new Date().toISOString(), nonce: "x".repeat(16) }, signature: "x" };
      case "peerToken":
        return { payload: { serverId: "x", peer: "x", at: new Date().toISOString(), nonce: "x".repeat(16) }, signature: "x" };
      default:
        return undefined;
    }
  };
  const send = (browser: TestBrowser, route: Route, options: { origin?: string | null; headers?: Record<string, string>; body?: string } = {}) => {
    const body = options.body ?? (example(route) === undefined ? undefined : JSON.stringify(example(route)));
    return browser.request(route.path.replace(/\{[A-Za-z]+\}/g, "x"), {
      method: route.method.toUpperCase(),
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...options.headers },
      ...(body === undefined ? {} : { body }),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
    });
  };

  it("keep the Servers page's routes to server admins with a session, from this server's pages", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const admin = await adminOf(a);
    await admin.api("POST", "/api/v0/invitations", { email: h.users.invited.email });
    const ivy = a.browser();
    expect((await ivy.login(h, h.users.invited)).status).toBe(302);
    for (const route of SERVERS_ROUTES.filter((r) => r.auth === "serverAdmin")) {
      expect((await send(a.browser(), route)).status, route.operationId).toBe(401);
      const denied = await send(ivy, route);
      expect(denied.status, route.operationId).toBe(403);
      expect(JSON.parse(denied.text).error.code).toBe("ACCESS_DENIED");
      if (route.method !== "get") {
        const evil = await send(admin, route, { origin: "https://evil.example" });
        expect(evil.status, route.operationId).toBe(403);
        expect(JSON.parse(evil.text).error.code).toBe("BAD_ORIGIN");
      }
    }
  });

  it("take only JSON, as their schemas say, and never look at Origin on the peer routes", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const admin = await adminOf(a);
    for (const route of ROUTES_HERE.filter((r) => r.method !== "get")) {
      const browser = route.auth === "serverAdmin" ? admin : a.browser();
      // Every body is read, and refused, before a token is looked at.
      const text = await send(browser, route, { headers: { "content-type": "text/plain" }, body: "hello" });
      expect(text.status, route.operationId).toBe(415);
      const large = await send(browser, route, { headers: { "content-type": "application/json" }, body: JSON.stringify({ x: "x".repeat(route.path.startsWith("/api/v0/peer/") ? 33 * 1024 * 1024 : 1024 * 1024) }) });
      expect(large.status, route.operationId).toBe(413);
      if (route.body !== undefined && route.auth !== "peer") {
        const extra = await send(browser, route, { headers: { "content-type": "application/json" }, body: JSON.stringify({ ...(example(route) as object), extra: 1 }) });
        expect(extra.status, route.operationId).toBe(400);
        expect(JSON.parse(extra.text).error.code).toBe("INVALID_INPUT");
      }
      if (route.path.startsWith("/api/v0/peer/")) {
        const evil = await send(browser, route, { origin: "https://evil.example" });
        expect(evil.status, route.operationId).not.toBe(403);
      }
    }
    // Under /api/v0/peer/, bodies up to 32 MB pass.
    const big = await a.browser().request("/api/v0/peer/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ x: "x".repeat(2 * 1024 * 1024) }) });
    expect(big.status).toBe(400);
    // A 33 MB body for each peer route takes a while.
  }, 30_000);

  it("answer the peer routes with a token only, and the rest with a body that fits", async () => {
    const { a, b } = await pair();
    const token = b.server.peers.runLinks()[0]?.token ?? "";
    for (const route of PEER_ROUTES.filter((r) => r.auth === "peer")) {
      expect((await send(a.browser(), route)).status, route.operationId).toBe(401);
      const withToken = await send(a.browser(), route, { headers: { authorization: `Bearer ${token}` } });
      expect([200, 404, 409], route.operationId).toContain(withToken.status);
      if (route.body !== undefined) {
        const bad = await send(a.browser(), route, { headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: "[]" });
        expect(bad.status, route.operationId).toBe(400);
      }
    }
    // Ten failures from one address, and then even a good token waits.
    for (let i = 0; i < 10; i++) await a.browser().request("/api/v0/peer/token/rotate", { method: "POST" });
    for (const route of PEER_ROUTES.filter((r) => r.auth === "peer")) {
      expect((await send(a.browser(), route, { headers: { authorization: `Bearer ${token}` } })).status, route.operationId).toBe(429);
    }
    // The server's own facts.
    const info = await a.browser().api("GET", "/api/v0/peer/info");
    expect(info.body).toMatchObject({ serverId: a.server.peers.serverId, serverName: "Alpha", fingerprint: a.server.peers.fingerprint, issuer: h.issuer, clientId: h.client.clientId });
  });

  it("refuse signed requests that don't hold up", async () => {
    const { a, b } = await pair();
    const { signed } = await import("../src/peers/client.js");
    const { newKeyPair } = await import("../src/peers/keys.js");
    const stranger = newKeyPair();
    const token = await a.browser().api("POST", "/api/v0/peer/token", signed(stranger.privateKey, { serverId: b.server.peers.serverId, peer: a.server.peers.serverId }, new Date()));
    expect(token.status).toBe(401);
    expect(token.body.error.code).toBe("PEER_UNAUTHENTICATED");
    const status = await a.browser().api("POST", "/api/v0/peer/join/status", signed(stranger.privateKey, { requestId: "nothing", serverId: "x" }, new Date()));
    expect(status.status).toBe(404);
    // b's own key gets b a token, for a link to a; asking for one to another server is refused.
    const key = b.server.serverDb.serverKey ?? "";
    expect((await a.browser().api("POST", "/api/v0/peer/token", signed(key, { serverId: b.server.peers.serverId, peer: a.server.peers.serverId }, new Date()))).status).toBe(200);
    expect((await a.browser().api("POST", "/api/v0/peer/token", signed(key, { serverId: b.server.peers.serverId, peer: "elsewhere" }, new Date()))).status).toBe(401);
    // A removed server gets none.
    const adminA = await adminOf(a);
    await adminA.api("POST", `/api/v0/server/servers/${b.server.peers.serverId}/remove`);
    const removed = await a.browser().api("POST", "/api/v0/peer/token", signed(key, { serverId: b.server.peers.serverId, peer: a.server.peers.serverId }, new Date()));
    expect(removed.body.error.code).toBe("PEER_REVOKED");
    // A joining server's question must be on time, like every signed request.
    const c = await joining(a, "Gamma");
    const [request] = await a.server.peers.pendingJoins();
    const late = signed(c.server.serverDb.serverKey ?? "", { requestId: request?.requestId ?? "", serverId: request?.serverId ?? "" }, new Date(Date.now() - 10 * 60 * 1000));
    expect((await a.browser().api("POST", "/api/v0/peer/join/status", late)).status).toBe(401);
    // A request from a server the deployment knows by then can't be approved.
    const at = new Date().toISOString();
    await a.server.deployment.changeServer(request?.serverId ?? "", () => ({
      ...(a.server.deployment.self as NonNullable<typeof a.server.deployment.self>),
      serverId: request?.serverId ?? "",
      name: "Gamma",
      joinedAt: at,
      changedAt: at,
    }));
    const twice = await adminA.api("POST", `/api/v0/server/join-requests/${request?.requestId}/approve`);
    expect(twice.status).toBe(409);
    expect(twice.body.error).toMatchObject({ code: "JOIN_REFUSED", details: { reason: "member" } });
    // Join requests that aren't waiting any more can't be decided.
    for (const decision of ["approve", "refuse"]) {
      expect((await adminA.api("POST", `/api/v0/server/join-requests/nothing/${decision}`)).status).toBe(404);
    }
  });
});

afterAll(() => {
  expect(missingCoverage([...SERVERS_ROUTES, ...PEER_ROUTES], ONLY_ON_FAULTS)).toEqual([]);
});

describe("joining from the console and the container", () => {
  it("run with CROMDB_JOIN sets up a joining server, learning the login provider from the server asked", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const { run } = await import("../src/cli/run.js");
    const dir = tempDir();
    try {
      const missing = scriptedIo({ env: { CROMDB_JOIN: a.server.url } });
      expect(await run(missing, dir.join("data"), "127.0.0.1:0", async () => 0)).toBe(1);
      expect(missing.errors.filter((line) => line.startsWith("CROMDB_")).map((line) => line.split(" ")[0])).toEqual([
        "CROMDB_SERVER_NAME",
        "CROMDB_PUBLIC_URL",
        "CROMDB_CLIENT_SECRET",
      ]);
      const io = scriptedIo({
        env: { CROMDB_JOIN: a.server.url, CROMDB_SERVER_NAME: "Docker Two", CROMDB_PUBLIC_URL: "http://localhost:8081", CROMDB_CLIENT_SECRET: h.client.secret, CROMDB_ADMIN_EMAIL: "x@example.com" },
      });
      let started = false;
      expect(await run(io, dir.join("data"), "127.0.0.1:0", async () => ((started = true), 0))).toBe(0);
      expect(started).toBe(true);
      expect(io.lines).toContain("CROMDB_ADMIN_EMAIL is not used: a server joining a deployment gets its people from it.");
      expect(io.lines).toContain(`Alpha's fingerprint: ${a.server.peers.fingerprint}`);
      const { createLevel4Driver } = await import("@cromdb/driver-level-4");
      const { ServerDb } = await import("../src/store/server-db.js");
      const driver = createLevel4Driver();
      const db = await ServerDb.open(driver, dir.join("data", "server.cromdb"));
      expect(db.joining).toBe(true);
      expect(db.settings).toMatchObject({ serverName: "Docker Two", oidcIssuer: h.issuer, oidcClientId: h.client.clientId });
      expect(db.join).toMatchObject({ address: a.server.url, state: "asking" });
      await db.close();
      await driver.shutdown();
      // join-again --join asks another server.
      const again = scriptedIo();
      expect(await main(["join-again", "--data", dir.join("data"), "--join", "http://other.example:8080/"], again)).toBe(0);
      expect(again.lines).toEqual(["The server asks http://other.example:8080 to join its deployment when it starts."]);
    } finally {
      dir.remove();
    }
  });

  it("setup refuses another login provider, and an admin email, for a server that joins", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const dir = tempDir();
    try {
      const flags = ["setup", "--data", dir.join("data"), "--join", a.server.url, "--server-name", "B", "--public-url", "http://localhost:8081", "--listen", "127.0.0.1:0", "--trust-proxy", "no"];
      const issuer = scriptedIo({ env: { CROMDB_CLIENT_SECRET: "x" } });
      expect(await main([...flags, "--issuer", h.otherIssuer], issuer)).toBe(1);
      expect(issuer.errors).toEqual([`--issuer: the deployment logs people in with ${h.issuer}; a server joining it uses the same`]);
      const email = scriptedIo({ env: { CROMDB_CLIENT_SECRET: "x" } });
      expect(await main([...flags, "--admin-email", "a@example.com"], email)).toBe(2);
      expect(email.errors[0]).toBe("--admin-email is for a new deployment: a server joining one gets its people from it");
      const plain = scriptedIo({ env: { CROMDB_CLIENT_SECRET: "x" } });
      expect(await main(["setup", "--data", dir.join("data"), "--join", "http://localhost:9/"], plain)).toBe(1);
    } finally {
      dir.remove();
    }
  });
});

describe("one link per pair of servers", () => {
  it("refuses a second link the other way, here and on the peer, and says who runs it", async () => {
    const { a, b, adminA, ids } = await trio();
    const onA = await adminA.api("POST", `/api/v0/server/servers/${ids.b}/link`, { address: b.server.url });
    expect(onA.status).toBe(409);
    expect(onA.body.error).toMatchObject({ code: "LINK_EXISTS", details: { runner: ids.b } });
    // Asked directly, b refuses too: it runs the link to a.
    const { signed } = await import("../src/peers/client.js");
    const direct = await b.browser().api("POST", "/api/v0/peer/token", signed(a.server.serverDb.serverKey ?? "", { serverId: ids.a, peer: ids.b }, new Date()));
    expect(direct.status).toBe(409);
    expect(direct.body.error).toMatchObject({ code: "LINK_EXISTS", details: { runner: ids.b } });
    expect(a.server.peers.runLinks()).toEqual([]);
  });

  it("shows on the side that doesn't run it when the runner last synced, and what came in", async () => {
    const { a, adminA, adminB, ids } = await pair().then((p) => ({ ...p, ids: { b: p.b.server.peers.serverId, a: p.a.server.peers.serverId } }));
    await adminB.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    await syncNow(adminB, ids.a);
    const beta = (await adminA.api("GET", "/api/v0/server/servers")).body.servers.find((server: { serverId: string }) => server.serverId === ids.b);
    expect(beta.links).toEqual([expect.objectContaining({ runHere: false, sync: null, served: { lastAt: expect.any(String), received: expect.any(Number) } })]);
    expect(beta.links[0].served.received).toBeGreaterThan(0);
    void a;
  });
});

// ---------------------------------------------------------------------------
// Databases across servers

async function newDatabase(browser: TestBrowser, name: string): Promise<string> {
  const made = await browser.api("POST", "/api/v0/databases", { name });
  expect(made.status).toBe(201);
  return made.body.databaseId;
}

async function writeDocument(browser: TestBrowser, databaseId: string, title: string): Promise<string> {
  const made = await browser.api("POST", `/api/v0/databases/${databaseId}/documents`, { content: { title } });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.document?.id ?? made.body.id;
}

const titleOf = async (browser: TestBrowser, databaseId: string, documentId: string) =>
  (await browser.api("GET", `/api/v0/databases/${databaseId}/documents/${documentId}`)).body?.content?.title as string | undefined;

const catalogOf = async (browser: TestBrowser, databaseId: string) =>
  ((await browser.api("GET", "/api/v0/server/databases")).body.databases as { databaseId: string }[]).find((entry) => entry.databaseId === databaseId) as any;

describe("databases across servers", () => {
  it("go to another server with a ticket: delivered over the link, or collected in its round", async () => {
    const { a, b, adminA, adminB, } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    // Made on b, which runs the link to a: the ticket is delivered at once.
    const onB = await newDatabase(adminB, "Field notes");
    const doc = await writeDocument(adminB, onB, "From b");
    const delivered = await adminB.api("POST", `/api/v0/server/databases/${onB}/add`, { serverId: ids.a });
    expect(delivered.body).toEqual({ delivery: "delivered" });
    await until(async () => (await titleOf(adminA, onB, doc)) === "From b", "the document on a");
    // Made on a, which runs no link to b: the ticket waits until b's round collects it.
    await syncNow(adminB, ids.a);
    const onA = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    const kept = await adminA.api("POST", `/api/v0/server/databases/${onA}/add`, { serverId: ids.b });
    expect(kept.body).toEqual({ delivery: "collect" });
    const round = await syncNow(adminB, ids.a);
    expect(round.body.databases.map((entry: { name: string; error: unknown }) => [entry.name, entry.error])).toEqual(
      expect.arrayContaining([
        ["Field notes", null],
        ["Ledger", null],
      ]),
    );
    expect(b.server.databases.get(onA)?.status).toBe("open");
    // Writes on both sides meet.
    const fromA = await writeDocument(adminA, onA, "From a");
    await syncNow(adminB, ids.a);
    expect(await titleOf(adminB, onA, fromA)).toBe("From a");
    const entry = await catalogOf(adminA, onA);
    expect(entry).toMatchObject({ name: "Ledger", here: true, home: { serverId: ids.a, here: true } });
    expect(entry.holders.map((holder: { name: string }) => holder.name).sort()).toEqual(["Alpha", "Beta"]);
    expect((await adminA.api("POST", `/api/v0/server/databases/${onA}/add`, { serverId: ids.b })).body.error.code).toBe("ALREADY_HELD");
    expect(b.logs.some((line) => /^Synced with Alpha: the directory and 2 databases, /.test(line))).toBe(true);
  });

  it("are added here from a holder this server runs a link to", async () => {
    const { a, b, adminA, adminB } = await pair();
    const id = await newDatabase(adminA, "Inventory");
    const doc = await writeDocument(adminA, id, "Shelf 1");
    await syncNow(adminB, a.server.peers.serverId);
    const elsewhere = await catalogOf(adminB, id);
    expect(elsewhere).toMatchObject({ here: false, home: { serverId: a.server.peers.serverId, here: false, state: "elsewhere" } });
    const added = await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    expect(added.status).toBe(200);
    expect(added.body.here).toBe(true);
    expect(await titleOf(adminB, id, doc)).toBe("Shelf 1");
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`)).body.error.code).toBe("ALREADY_HELD");
    expect((await adminB.api("POST", "/api/v0/server/databases/nothing/add-here")).status).toBe(404);
  });

  it("need a link between the two servers, and say so", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta");
    await approveAll(a, adminA, b);
    const c = await joining(a, "Gamma");
    await approveAll(a, adminA, c);
    const adminB = await adminOf(b);
    const adminC = await adminOf(c);
    await syncNow(adminB, a.server.peers.serverId);
    const id = await newDatabase(adminB, "Private");
    await syncNow(adminB, a.server.peers.serverId);
    await syncNow(adminC, a.server.peers.serverId);
    const toC = await adminB.api("POST", `/api/v0/server/databases/${id}/add`, { serverId: c.server.peers.serverId });
    expect(toC.status).toBe(409);
    expect(toC.body.error).toMatchObject({ code: "LINK_NEEDED", details: { serverId: c.server.peers.serverId } });
    const here = await adminC.api("POST", `/api/v0/server/databases/${id}/add-here`);
    expect(here.body.error).toMatchObject({ code: "LINK_NEEDED", details: { serverId: b.server.peers.serverId } });
    // Linked, it works.
    expect((await adminC.api("POST", `/api/v0/server/servers/${b.server.peers.serverId}/link`, { address: b.server.url })).status).toBe(200);
    expect((await adminC.api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
  });

  it("change their access lists and name only on their home; elsewhere 409 NOT_HOME, and the name follows", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Projects");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    const acl = await adminB.api("GET", `/api/v0/databases/${id}/acl`);
    const refused = await adminB.api("PUT", `/api/v0/databases/${id}/acl`, { ...acl.body, readers: [...acl.body.readers, "*"], version: undefined, createdAt: undefined, createdBy: undefined, updatedAt: undefined, updatedBy: undefined }, { "if-match": acl.headers.get("etag") ?? "" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatchObject({ code: "NOT_HOME", details: { home: ids.a, homeName: "Alpha", homeRemoved: false } });
    const settings = await adminB.api("GET", `/api/v0/databases/${id}/settings`);
    const rename = await adminB.api("PUT", `/api/v0/databases/${id}/settings`, { name: "Elsewhere", purgeAfterDays: settings.body.purgeAfterDays }, { "if-match": settings.headers.get("etag") ?? "" });
    expect(rename.body.error.code).toBe("NOT_HOME");
    // Purge days may change anywhere.
    const purge = await adminB.api("PUT", `/api/v0/databases/${id}/settings`, { name: "Projects", purgeAfterDays: 40 }, { "if-match": settings.headers.get("etag") ?? "" });
    expect(purge.status).toBe(200);
    expect((await adminB.api("GET", `/api/v0/databases/${id}`)).body.home).toMatchObject({ serverId: ids.a, here: false, state: "elsewhere" });
    // On the home, the new name reaches every holder.
    const onA = await adminA.api("GET", `/api/v0/databases/${id}/settings`);
    expect((await adminA.api("PUT", `/api/v0/databases/${id}/settings`, { name: "Projects 2027", purgeAfterDays: onA.body.purgeAfterDays }, { "if-match": onA.headers.get("etag") ?? "" })).status).toBe(200);
    await syncNow(adminB, ids.a);
    expect(b.server.databases.get(id)?.record.name).toBe("Projects 2027");
  });

  it("are removed from a server by another holder, and leave it once that reaches it", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Scratch");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: ids.a })).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: "nobody" })).status).toBe(404);
    const removed = await adminA.api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: ids.b });
    expect(removed.status).toBe(200);
    await until(async () => {
      await syncNow(adminB, ids.a);
      return b.server.databases.get(id) === undefined;
    }, "the database leaving b");
    expect(readdirSync(join(b.server.paths.databases, "removed"))).toHaveLength(1);
    expect(b.logs.some((line) => line.includes("was removed from this server by another"))).toBe(true);
    await until(async () => {
      await syncNow(adminB, ids.a);
      return (await catalogOf(adminA, id)).holders.length === 1;
    }, "a seeing b no longer holds it");
  });

  it("are never removed from their home, and another server's copy is removed from it, not retired", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    // Removing it from its home, from another holder: refused, and the home still holds it.
    const fromHome = await adminB.api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: ids.a });
    expect(fromHome.status).toBe(409);
    expect(fromHome.body.error).toMatchObject({ code: "NOT_ALLOWED", details: { home: ids.a } });
    expect(fromHome.body.error.message).toBe("Alpha is this database's home: move the home to another server that holds it first");
    expect((await catalogOf(adminA, id)).holders).toHaveLength(2);
    // Retiring b's copy outright on a: refused, pointing to the removal.
    const instanceB = (await catalogOf(adminA, id)).holders.find((holder: { serverId: string }) => holder.serverId === ids.b).instanceId;
    const listed = await adminA.api("GET", `/api/v0/databases/${id}/replicas`);
    expect(listed.body.replicas.find((replica: { instanceId: string }) => replica.instanceId === instanceB).heldBy).toEqual({ serverId: ids.b, name: "Beta" });
    const retire = await adminA.api("POST", `/api/v0/databases/${id}/replicas/${instanceB}/retire`);
    expect(retire.status).toBe(409);
    expect(retire.body.error).toMatchObject({ code: "RETIRE_REFUSED", details: { serverId: ids.b, serverName: "Beta" } });
    // A copy that belongs to no server of the deployment is still retired outright.
    const opened = a.server.databases.get(id);
    if (opened?.status !== "open") throw new Error("Ledger isn't open on a");
    const handle = opened.handle;
    await a.server.databases.driver.call("replicas.register", { handle, principal: { id: "cromdb-server" }, name: "laptop" });
    const outside = (await adminA.api("GET", `/api/v0/databases/${id}/replicas`)).body.replicas.find((replica: { name?: string }) => replica.name === "laptop");
    expect(outside.heldBy).toBeUndefined();
    expect((await adminA.api("POST", `/api/v0/databases/${id}/replicas/${outside.instanceId}/retire`)).status).toBe(204);
    // Once the home moves to b, a's copy can be removed from b.
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/home/move`, { serverId: ids.b })).status).toBe(200);
    await syncNow(adminB, ids.a);
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: ids.a })).status).toBe(200);
  });

  it("have their home moved by the home, and taken over once its server is removed, pending until every other holder acknowledges", async () => {
    const { a, b, c, adminA, adminB, adminC, ids } = await trio();
    const id = await newDatabase(adminA, "Shared");
    await syncNow(adminB, ids.a);
    await syncNow(adminC, ids.a);
    for (const admin of [adminB, adminC]) expect((await admin.api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
    await syncNow(adminB, ids.a);
    await syncNow(adminB, ids.c);
    // Moving: only on the home, only to a holder.
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/home/move`, { serverId: ids.c })).body.error.code).toBe("NOT_HOME");
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/home/move`, { serverId: "nobody" })).status).toBe(404);
    const moved = await adminA.api("POST", `/api/v0/server/databases/${id}/home/move`, { serverId: ids.b });
    expect(moved.body.home).toMatchObject({ serverId: ids.b, here: false, kind: "move" });
    await syncNow(adminB, ids.a);
    expect((await adminB.api("GET", `/api/v0/databases/${id}`)).body.home).toMatchObject({ here: true, state: "home" });
    // b is removed; a and c are left. The offer lists the database, held on a.
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/home/take-over`)).body.error.code).toBe("HOME_NOT_REMOVED");
    const removal = await adminA.api("POST", `/api/v0/server/servers/${ids.b}/remove`);
    expect(removal.body.databases).toEqual([{ databaseId: id, name: "Shared", heldHere: true, holders: expect.arrayContaining([ids.a, ids.c]) }]);
    // Its copy of the database is retired here.
    const bInstance = a.server.deployment.server(ids.b)?.holds[id];
    const replicas = (await adminA.api("GET", `/api/v0/databases/${id}/replicas`)).body.replicas as { instanceId: string; status: string }[];
    expect(replicas.find((replica) => replica.instanceId === bInstance)?.status).toBe("retired");
    expect((await adminA.api("GET", `/api/v0/databases/${id}`)).body.home).toMatchObject({ serverId: ids.b, removed: true, here: false });
    const acl = await adminA.api("GET", `/api/v0/databases/${id}/acl`);
    const frozen = await adminA.api("PUT", `/api/v0/databases/${id}/acl`, { admins: acl.body.admins, creators: acl.body.creators, writers: acl.body.writers, readers: acl.body.readers, noAccess: acl.body.noAccess }, { "if-match": acl.headers.get("etag") ?? "" });
    expect(frozen.body.error).toMatchObject({ code: "NOT_HOME", details: { homeRemoved: true } });
    const taken = await adminA.api("POST", `/api/v0/server/databases/${id}/home/take-over`);
    expect(taken.body.home).toMatchObject({ serverId: ids.a, state: "pending", waitingFor: [ids.c] });
    // c learns of it from a (c runs a link to a), acknowledges, and a confirms.
    await until(async () => {
      await syncNow(adminC, ids.a);
      return (await catalogOf(adminA, id)).home.state === "home";
    }, "a becoming the home");
    expect(a.logs.some((line) => line.startsWith('This server is the home of database "Shared" now'))).toBe(true);
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/home/confirm`)).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminA.api("PUT", `/api/v0/databases/${id}/acl`, { admins: acl.body.admins, creators: acl.body.creators, writers: acl.body.writers, readers: acl.body.readers, noAccess: acl.body.noAccess }, { "if-match": acl.headers.get("etag") ?? "" })).status).toBe(200);
    void b;
    void c;
  });

  it("can have a pending takeover confirmed without waiting, and say when a takeover is impossible", async () => {
    const { a, adminA, adminB, adminC, ids } = await trio();
    const id = await newDatabase(adminB, "Notes on b");
    await syncNow(adminB, ids.a);
    await syncNow(adminB, ids.c);
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/add`, { serverId: ids.c })).body).toEqual({ delivery: "delivered" });
    await syncNow(adminB, ids.a);
    await syncNow(adminB, ids.c);
    await adminC.api("POST", `/api/v0/server/servers/${ids.b}/remove`);
    // a doesn't hold it: it can't take it over.
    await adminA.api("POST", `/api/v0/server/servers/${ids.b}/remove`);
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/home/take-over`)).body.error.code).toBe("NOT_ALLOWED");
    expect((await adminA.api("POST", "/api/v0/server/databases/nothing/home/take-over")).status).toBe(404);
    expect((await adminA.api("POST", "/api/v0/server/databases/nothing/home/confirm")).status).toBe(404);
    expect((await adminA.api("POST", "/api/v0/server/databases/nothing/home/move", { serverId: ids.a })).status).toBe(404);
    expect((await adminA.api("POST", "/api/v0/server/databases/nothing/remove", { serverId: ids.a })).status).toBe(404);
    expect((await adminA.api("POST", "/api/v0/server/databases/nothing/add", { serverId: ids.a })).status).toBe(404);
    const taken = await adminC.api("POST", `/api/v0/server/databases/${id}/home/take-over`);
    expect(taken.body.home.state).toBe("home");
    void a;
  });

  it("can't be delivered to a server that can't be reached", async () => {
    const { b, c, adminB, ids } = await trio();
    const id = await newDatabase(adminB, "Lost letter");
    await syncNow(adminB, ids.c);
    await c.server.close();
    started.splice(started.indexOf(c), 1);
    const failed = await adminB.api("POST", `/api/v0/server/databases/${id}/add`, { serverId: ids.c });
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe("PEER_UNREACHABLE");
    const here = await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    expect(here.body.error.code).toBe("ALREADY_HELD");
    void b;
    c.server = c.server;
  });

  it("are handed over between servers only as their peer routes allow", async () => {
    const { a, b, adminA, adminB } = await pair();
    const id = await newDatabase(adminA, "Tickets");
    const token = b.server.peers.runLinks()[0]?.token ?? "";
    const post = (path: string, body: unknown) => a.browser().request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await post("/api/v0/peer/tickets/request", { databaseId: "nothing" })).status).toBe(404);
    const ticket = JSON.parse((await post("/api/v0/peer/tickets/request", { databaseId: id })).text).ticket;
    expect(ticket).toMatchObject({ databaseId: id });
    // a holds it: a ticket delivered to a is refused; one for a database a doesn't know is too.
    expect((await post("/api/v0/peer/tickets/deliver", { databaseId: id, ticket })).status).toBe(409);
    expect((await post("/api/v0/peer/tickets/deliver", { databaseId: "unknown", ticket })).status).toBe(404);
    expect(JSON.parse((await a.browser().request("/api/v0/peer/tickets", { headers: { authorization: `Bearer ${token}` } })).text)).toEqual({ tickets: [], wanted: [] });
    await syncNow(adminB, a.server.peers.serverId);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    await syncNow(adminB, a.server.peers.serverId);
    expect((await post("/api/v0/peer/tickets/request", { databaseId: id })).status).toBe(409);
    // A new copy only in place of the caller's own copy, and delivered only when asked for.
    const notYours = await post("/api/v0/peer/tickets/request", { databaseId: id, replaces: "someone-else" });
    expect([notYours.status, JSON.parse(notYours.text).error.code]).toEqual([409, "NOT_ALLOWED"]);
    const unasked = await post("/api/v0/peer/tickets/deliver", { databaseId: id, ticket, replaces: "someone-else" });
    expect([unasked.status, JSON.parse(unasked.text).error.code]).toEqual([409, "NOT_ALLOWED"]);
    void adminA;
  });
});

describe("after a start", () => {
  /** a and b with "Shared" on both and an invitation for Ivy that b knows, then b restarted. */
  async function restartedPair() {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Shared");
    await syncNow(adminB, ids.a);
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
    const doc = await writeDocument(adminB, id, "Before");
    expect((await adminA.api("POST", "/api/v0/invitations", { email: h.users.invited.email })).status).toBe(201);
    await syncNow(adminB, ids.a);
    await b.restart();
    // Logging in works for people this server knows.
    const admin = await adminOf(b);
    return { a, b, adminA, admin, ids, id, doc };
  }

  it("holds changes to a database other servers hold, and to the directory, until a first sync; reading and known logins work", async () => {
    const { b, admin, ids, id, doc } = await restartedPair();
    expect(b.logs).toContain('Changes wait until this server reaches another server that holds them: the directory, "Shared"');
    expect((await admin.api("GET", `/api/v0/databases/${id}`)).body.syncPending).toBe(true);
    expect(await titleOf(admin, id, doc)).toBe("Before");
    const write = await admin.api("POST", `/api/v0/databases/${id}/documents`, { content: { title: "Held" } });
    expect(write.status).toBe(503);
    expect(write.body.error).toMatchObject({ code: "SYNC_PENDING", details: { databaseId: id, directory: false } });
    expect(write.headers.get("retry-after")).toBe("10");
    const invite = await admin.api("POST", "/api/v0/invitations", { email: "pat@example.com" });
    expect(invite.status).toBe(503);
    expect(invite.body.error).toMatchObject({ code: "SYNC_PENDING", details: { directory: true } });
    // A first login (an admission) waits too.
    const ivy = b.browser();
    const refused = await ivy.login(h, h.users.invited);
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("waiting to sync with the other servers");
    const view = await admin.api("GET", "/api/v0/server/servers");
    expect(view.body.writesHeld).toEqual([
      { databaseId: b.server.serverDb.identity.directoryDatabaseId, name: "Directory", directory: true, holders: [ids.a] },
      { databaseId: id, name: "Shared", directory: false, holders: [ids.a] },
    ]);
    // A round with a: both are taken again.
    expect((await syncNow(admin, ids.a)).status).toBe(200);
    expect((await admin.api("GET", "/api/v0/server/servers")).body.writesHeld).toEqual([]);
    expect(b.logs).toContain("Changes to the directory are taken again: it synced with Alpha");
    expect(b.logs).toContain('Changes to database "Shared" are taken again: it synced with Alpha');
    await writeDocument(admin, id, "After");
    expect((await admin.api("POST", "/api/v0/invitations", { email: "pat@example.com" })).status).toBe(201);
    expect((await b.browser().login(h, h.users.invited)).status).toBe(302);
  });

  it("ends the wait on a hello from the server that runs the link, too", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Shared");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    // a, which doesn't run the link, starts again: b's round says hello to it.
    await a.restart();
    const admin = await adminOf(a);
    expect((await admin.api("GET", `/api/v0/databases/${id}`)).body.syncPending).toBe(true);
    // a listens on a new port now: b links to it there, and its round says hello.
    expect((await adminB.api("POST", `/api/v0/server/servers/${ids.a}/link`, { address: a.server.url })).status).toBe(200);
    expect((await admin.api("GET", `/api/v0/databases/${id}`)).body.syncPending).toBe(false);
    expect(a.logs).toContain('Changes to database "Shared" are taken again: it synced with Beta');
  });

  it("can be taken at once by a server admin, one database or all, logged", async () => {
    const { b, admin, ids, id } = await restartedPair();
    const one = await admin.api("POST", "/api/v0/server/writes/take", { databaseId: id });
    expect(one.status).toBe(200);
    expect(one.body.released).toEqual([{ databaseId: id, name: "Shared", directory: false, holders: [ids.a] }]);
    expect(b.logs).toContainEqual(expect.stringMatching(/^Changes to database "Shared" taken now by .+, before this server reached another that holds it$/));
    await writeDocument(admin, id, "Taken");
    expect((await admin.api("POST", "/api/v0/server/writes/take", { databaseId: id })).status).toBe(404);
    expect((await admin.api("POST", "/api/v0/server/writes/take", { databaseId: 7 })).status).toBe(400);
    const all = await admin.api("POST", "/api/v0/server/writes/take", {});
    expect(all.body.released.map((entry: { directory: boolean }) => entry.directory)).toEqual([true]);
    expect(b.logs).toContainEqual(expect.stringMatching(/^Changes to the directory taken now by /));
    expect((await admin.api("POST", "/api/v0/invitations", { email: "pat@example.com" })).status).toBe(201);
  });

  it("holds nothing on a server alone, or on one that has just joined", async () => {
    const { adminA, adminB } = await pair();
    expect((await adminB.api("GET", "/api/v0/server/servers")).body.writesHeld).toEqual([]);
    expect((await adminA.api("GET", "/api/v0/server/servers")).body.writesHeld).toEqual([]);
    const alone = await newServer({ serverName: "Solo" });
    await alone.restart();
    expect((await (await adminOf(alone)).api("GET", "/api/v0/server/servers")).body.writesHeld).toEqual([]);
  });
});

describe("a new copy in place of this server's", () => {
  it("comes at once over a link this server runs: the old copy retired, its file kept to recover from", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    const synced = await writeDocument(adminB, id, "Synced");
    await syncNow(adminB, ids.a);
    // Written on b, never synced: only the old file has it.
    const lost = await writeDocument(adminB, id, "Only on b");
    const old = (await catalogOf(adminA, id)).holders.find((holder: { serverId: string }) => holder.serverId === ids.b).instanceId;
    const made = await adminB.api("POST", `/api/v0/server/databases/${id}/new-copy`);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toEqual({ from: ids.a, fromName: "Alpha", delivery: "now", replaced: expect.stringMatching(/^databases\/replaced\/.+\.cromdb\.\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/) });
    expect(a.logs).toContain('Gave Beta a new copy of database "Ledger"; its old copy is retired');
    expect(b.logs).toContainEqual(expect.stringMatching(/^Database .+ \("Ledger"\) has a new copy from Alpha, by .+; the old file is kept as databases\/replaced\//));
    // The new copy has what a had, and not what only b's old copy had.
    expect(await titleOf(adminB, id, synced)).toBe("Synced");
    expect(await titleOf(adminB, id, lost)).toBeUndefined();
    const replicas = (await adminA.api("GET", `/api/v0/databases/${id}/replicas`)).body.replicas;
    expect(replicas.find((replica: { instanceId: string }) => replica.instanceId === old).status).toBe("retired");
    await syncNow(adminB, ids.a);
    expect((await catalogOf(adminA, id)).holders.find((holder: { serverId: string }) => holder.serverId === ids.b).instanceId).not.toBe(old);
    // Recover from the old file finds what only it had.
    const kept = (await adminB.api("GET", `/api/v0/databases/${id}/backups`)).body.replaced;
    expect(kept).toHaveLength(1);
    const found = await adminB.api("POST", `/api/v0/databases/${id}/recover`, { replaced: kept[0].name });
    expect(found.body.suspects).toBe(1);
    // It syncs both ways again.
    const after = await writeDocument(adminB, id, "After");
    await syncNow(adminB, ids.a);
    expect(await titleOf(adminA, id, after)).toBe("After");
  });

  it("comes in the other server's next round when that server runs the link", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    const asked = await adminA.api("POST", `/api/v0/server/databases/${id}/new-copy`);
    expect(asked.body).toEqual({ from: ids.b, fromName: "Beta", delivery: "waiting", replaced: null });
    expect((await adminA.api("GET", `/api/v0/databases/${id}`)).body.newCopy).toEqual({ from: ids.b, fromName: "Beta", requestedAt: expect.any(String) });
    const handle = () => (a.server.databases.get(id) as { handle?: string } | undefined)?.handle;
    const before = handle();
    await syncNow(adminB, ids.a);
    expect(handle()).not.toBe(before);
    expect((await adminA.api("GET", `/api/v0/databases/${id}`)).body.newCopy).toBeNull();
    expect(b.logs).toContain('Gave Alpha a new copy of database "Ledger"; its old copy is retired');
    expect(a.logs).toContainEqual(expect.stringMatching(/^Database .+ \("Ledger"\) has a new copy from Beta, by /));
    // Asked once, given once: the next round gives nothing more.
    await syncNow(adminB, ids.a);
    expect(b.logs.filter((line) => line.startsWith("Gave Alpha a new copy"))).toHaveLength(1);
  });

  it("needs another server that holds the database, and a link to it", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Alone");
    const alone = await adminA.api("POST", `/api/v0/server/databases/${id}/new-copy`);
    expect(alone.status).toBe(409);
    expect(alone.body.error).toMatchObject({ code: "NOT_ALLOWED", message: "No other server holds this database: restore it from a backup instead" });
    await syncNow(adminB, ids.a);
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/new-copy`)).status).toBe(404);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    // b revokes nothing, but a unreachable: the request fails, and b's copy is as it was.
    b.offline = true;
    const down = await adminB.api("POST", `/api/v0/server/databases/${id}/new-copy`);
    expect([down.status, down.body.error.code]).toEqual([502, "PEER_UNREACHABLE"]);
    b.offline = false;
    expect(b.server.databases.get(id)?.status).toBe("open");
  });

  it("then recover, finds what was written to a copy put back from an old file, whatever its versions are called", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const id = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    const doc = await writeDocument(adminB, id, "Start");
    await syncNow(adminB, ids.a);
    const live = join(b.dataDir, "databases", b.server.databases.get(id)?.record.file ?? "");
    const copy = join(b.dataDir, "copy-of-ledger");
    await b.restart(async () => copyFileSync(live, copy));
    let admin = await adminOf(b);
    await syncNow(admin, ids.a);
    const change = async (title: string) => {
      const read = await admin.api("GET", `/api/v0/databases/${id}/documents/${doc}`);
      const saved = await admin.api("PUT", `/api/v0/databases/${id}/documents/${doc}`, { content: { title } }, { "if-match": read.headers.get("etag") ?? "" });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    };
    await change("Seen by Alpha");
    await syncNow(admin, ids.a);

    // The old file is put back in place, and written to before b reaches a.
    await b.restart(async () => {
      for (const suffix of ["-wal", "-shm"]) rmSync(live + suffix, { force: true });
      copyFileSync(copy, live);
    });
    admin = await adminOf(b);
    expect((await admin.api("POST", "/api/v0/server/writes/take", { databaseId: id })).status).toBe(200);
    await change("Only on the old copy");
    // Alpha finds it went back and refuses it.
    expect((await syncNow(admin, ids.a)).body.databases).toEqual([expect.objectContaining({ databaseId: id, error: expect.objectContaining({ code: "REWIND_DETECTED" }) })]);

    // The way back the page offers: a new copy, then recover from the old file.
    expect((await admin.api("POST", `/api/v0/server/databases/${id}/new-copy`)).status).toBe(200);
    expect(await titleOf(admin, id, doc)).toBe("Seen by Alpha");
    const kept = (await admin.api("GET", `/api/v0/databases/${id}/backups`)).body.replaced;
    const found = await admin.api("POST", `/api/v0/databases/${id}/recover`, { replaced: kept[0].name });
    expect(found.body).toEqual({ suspects: 1, known: 0, seen: 0 });
    const [suspect] = (await admin.api("GET", `/api/v0/databases/${id}/suspects`)).body.suspects;
    expect(suspect).toMatchObject({ documentId: doc, reason: "concurrent", document: { content: { title: "Only on the old copy" } }, currentDocument: { content: { title: "Seen by Alpha" } } });
    const accepted = await admin.api("POST", `/api/v0/databases/${id}/suspects/${encodeURIComponent(suspect.key)}/accept`, { ifVersion: suspect.current });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    await syncNow(admin, ids.a);
    expect(await titleOf(adminA, id, doc)).toBe("Only on the old copy");
  });

  it("is what restoring a database other servers hold means: putting the backup back in place is refused", async () => {
    const a = await newServer({ serverName: "Alpha", backups: true });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta");
    await approveAll(a, adminA, b);
    const adminB = await adminOf(b);
    const id = await newDatabase(adminA, "Ledger");
    const set = (await adminA.api("POST", "/api/v0/server/backups")).body.name as string;
    await a.server.backups.settled();
    await syncNow(adminB, a.server.peers.serverId);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    await syncNow(adminB, a.server.peers.serverId);
    const restore = await adminA.api("POST", `/api/v0/server/backups/${set}/restore`, { databaseId: id });
    expect(restore.status).toBe(409);
    expect(restore.body.error).toMatchObject({ code: "RESTORE_REFUSED", details: { holders: [{ serverId: b.server.peers.serverId, name: "Beta" }] } });
    expect(restore.body.error.message).toBe("Other servers hold this database (Beta): put back in place, this copy would be one that went back. Get a new copy from one of them, then recover from this backup.");
    // Instead: a new copy, then recover from the set.
    expect((await adminA.api("POST", `/api/v0/server/databases/${id}/new-copy`)).body.delivery).toBe("waiting");
    await syncNow(adminB, a.server.peers.serverId);
    const recovered = await adminA.api("POST", `/api/v0/databases/${id}/recover`, { set });
    expect(recovered.status, JSON.stringify(recovered.body)).toBe(200);
  });
});

describe("restoring a whole server that syncs", () => {
  it("is refused, unless every other server is gone too (--alone)", async () => {
    const a = await newServer({ serverName: "Alpha" });
    const adminA = await adminOf(a);
    const b = await joining(a, "Beta", { backups: true });
    await approveAll(a, adminA, b);
    const adminB = await adminOf(b);
    const set = (await adminB.api("POST", "/api/v0/server/backups")).body.name as string;
    await b.server.backups.settled();
    const from = join(b.backupsDir, set);
    const into = join(b.backupsDir, "..", "restored");
    const check = scriptedIo();
    expect(await main(["restore", "--check", "--from", from], check)).toBe(0);
    expect(check.lines).toContainEqual(expect.stringMatching(/^The server synced with other servers: restoring it needs --alone, /));
    const refused = scriptedIo();
    expect(await main(["restore", "--data", into, "--from", from], refused)).toBe(1);
    expect(refused.errors.join(" ")).toContain("This server synced with other servers. Restored, each of its copies would be one they don't know");
    expect(existsSync(join(into, "server.cromdb"))).toBe(false);
    const alone = scriptedIo();
    expect(await main(["restore", "--data", into, "--from", from, "--alone"], alone)).toBe(0);
    expect(alone.lines).toContain("It synced with other servers. Once it starts, its changes wait for a sync that can't come: take changes now on its Servers page, and remove the servers that are gone.");
  });
});

describe("rounds that fail", () => {
  it("wait longer after each failure, up to 15 minutes and never less than the interval, and say when the next runs", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 30].map((failures) => nextRoundMs(failures, 60) / 60_000)).toEqual([1, 1, 2, 4, 8, 15, 15, 15]);
    expect(nextRoundMs(0, 10)).toBe(10_000);
    expect(nextRoundMs(1, 10)).toBe(60_000);
    expect(nextRoundMs(2, 1800)).toBe(1_800_000);
  });

  it("count on the Servers page, and a round that works starts again from the interval", async () => {
    const { a, b, adminB } = await pair();
    const peer = a.server.peers.serverId;
    b.offline = true;
    const first = await syncNow(adminB, peer);
    expect(first.body).toMatchObject({ reachable: false, failures: 1 });
    expect(Date.parse(first.body.nextAt) - Date.parse(first.body.lastAttemptAt)).toBeGreaterThanOrEqual(60_000);
    const second = await syncNow(adminB, peer);
    expect(second.body.failures).toBe(2);
    expect(Date.parse(second.body.nextAt) - Date.parse(second.body.lastAttemptAt)).toBeGreaterThanOrEqual(120_000);
    const link = (await adminB.api("GET", "/api/v0/server/servers")).body.servers.find((server: { serverId: string }) => server.serverId === peer).links[0];
    expect(link.sync).toMatchObject({ failures: 2, nextAt: second.body.nextAt });
    b.offline = false;
    const back = await syncNow(adminB, peer);
    expect(back.body).toMatchObject({ reachable: true, failures: 0 });
    expect(Date.parse(back.body.nextAt) - Date.parse(back.body.lastAttemptAt)).toBeLessThan(61_000);
  });

  it("show the fewest days left before a copy may go stale, counted from its last sync in", async () => {
    const { a, b, adminA, adminB } = await pair();
    const ids = { a: a.server.peers.serverId, b: b.server.peers.serverId };
    const serverA = async () => (await adminB.api("GET", "/api/v0/server/servers")).body.servers.find((server: { serverId: string }) => server.serverId === ids.a);
    expect((await serverA()).daysLeft).toBeNull();
    const id = await newDatabase(adminA, "Ledger");
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    const purge = (await adminB.api("GET", `/api/v0/databases/${id}/settings`)).body.purgeAfterDays;
    expect((await serverA()).daysLeft).toEqual({ days: purge, databaseId: id, name: "Ledger" });
    // Ten days on (the session wouldn't last that long, so b's service is asked).
    b.clockMs = 10 * 86_400_000;
    expect(await b.server.peers.fewestDaysLeft(ids.a)).toEqual({ days: purge - 10, databaseId: id, name: "Ledger" });
    // A's push, or b's round, takes a's changes again: the count starts over, and holds over a restart.
    await b.restart();
    await b.server.peers.runRound(b.server.peers.runLinks()[0]?.linkId ?? "");
    b.clockMs = 13 * 86_400_000;
    expect((await b.server.peers.fewestDaysLeft(ids.a))?.days).toBe(purge - 3);
  });
});

describe("databases across servers, when things go wrong", () => {
  it("can't be added here while every holder this server links to is down", async () => {
    const { a, adminA, adminB } = await pair();
    const id = await newDatabase(adminA, "Away");
    await syncNow(adminB, a.server.peers.serverId);
    await a.server.close();
    started.splice(started.indexOf(a), 1);
    const failed = await adminB.api("POST", `/api/v0/server/databases/${id}/add-here`);
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe("PEER_UNREACHABLE");
  });

  it("have a pending home made this server's without waiting, logged", async () => {
    const { a, b, adminB, adminC, ids } = await trio();
    const id = await newDatabase(await adminOf(a), "Pending");
    await syncNow(adminB, ids.a);
    await syncNow(adminC, ids.a);
    for (const admin of [adminB, adminC]) expect((await admin.api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
    await syncNow(adminB, ids.a);
    await adminB.api("POST", `/api/v0/server/servers/${ids.a}/remove`);
    const taken = await adminB.api("POST", `/api/v0/server/databases/${id}/home/take-over`);
    expect(taken.body.home).toMatchObject({ state: "pending", waitingFor: [ids.c] });
    const now = await adminB.api("POST", `/api/v0/server/databases/${id}/home/confirm`);
    expect(now.status).toBe(200);
    expect(now.body.home).toMatchObject({ serverId: ids.b, state: "home", kind: "confirm" });
    expect(b.logs.some((line) => /made this server the home of database "Pending" without waiting \(generation 3\); it had not been acknowledged by Gamma$/.test(line))).toBe(true);
  });
});
