// A database's backups and recovering from its old files: the backups the
// server keeps, recover, and the suspects it finds, accepted or discarded
// by the people the engine allows. Also making a backup put in place by
// hand the live replica.

import { copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RECOVERY_ROUTES } from "../src/http/recovery-routes.js";
import type { Route } from "../src/http/route.js";
import { fakeHarness, missingCoverage, ONLY_ON_FAULTS, startTestServer, type LoginHarness, type TestBrowser, type TestServer } from "./harness.js";
import { expectExit, runMain, tempDir } from "./helpers.js";

// Every test here makes backups or recovers from a replica: about 3 s each on
// a Windows runner, past the default 5 s now and then.
vi.setConfig({ testTimeout: 60_000 });

const SERVER = { id: "cromdb-server" };

let h: LoginHarness;
beforeAll(async () => {
  h = await fakeHarness();
});
/** What only a database with an old file put back answers, or one with a version a sync can't settle: old-files.test.ts and join-again.test.ts check those. */
const ELSEWHERE = (route: Route, status: number) =>
  (route.operationId === "oldFileDone" && [204, 403, 404, 409].includes(status)) || (route.operationId === "discardSuspect" && status === 409);

afterAll(async () => {
  await h.close();
  expect(missingCoverage(RECOVERY_ROUTES, (route, status) => ONLY_ON_FAULTS(route, status) || ELSEWHERE(route, status))).toEqual([]);
});

let t: TestServer;
afterEach(async () => {
  await t.close();
});

const base = (databaseId: string) => `/api/v0/databases/${databaseId}`;
const etag = (response: { headers: Headers }) => response.headers.get("etag") ?? "";

interface Notes {
  admin: TestBrowser;
  ivy: TestBrowser;
  sam: TestBrowser;
  ivyId: string;
  databaseId: string;
  /** The set made while "Notes" held Kept, Changing and Going. */
  set: string;
  kept: string;
  changing: string;
  going: string;
}

/**
 * A server with backups on and "Notes" backed up holding Kept, Changing and
 * Going. Ivy can read and write it; Sam can't see it.
 */
async function withNotes(): Promise<Notes> {
  t = await startTestServer(h, { backups: true });
  const admin = t.browser();
  expect((await admin.login(h, h.users.admin)).status).toBe(302);
  const ivyId = (await admin.api("POST", "/api/v0/invitations", { email: h.users.invited.email })).body.personId as string;
  expect((await admin.api("POST", "/api/v0/invitations", { email: h.users.uninvited.email })).status).toBe(201);
  const ivy = t.browser();
  expect((await ivy.login(h, h.users.invited)).status).toBe(302);
  const sam = t.browser();
  expect((await sam.login(h, h.users.uninvited)).status).toBe(302);
  const databaseId = (await admin.api("POST", "/api/v0/databases", { name: "Notes" })).body.databaseId as string;
  const acl = await admin.api("GET", `${base(databaseId)}/acl`);
  const { admins, creators, writers, readers, noAccess } = acl.body;
  expect((await admin.api("PUT", `${base(databaseId)}/acl`, { admins, creators: [...creators, ivyId], writers: [...writers, ivyId], readers: [...readers, ivyId], noAccess }, { "if-match": etag(acl) })).status).toBe(200);
  const make = async (title: string) => (await admin.api("POST", `${base(databaseId)}/documents`, { content: { title } })).body.id as string;
  const kept = await make("Kept");
  const changing = await make("Changing");
  const going = await make("Going");
  const started = await admin.api("POST", "/api/v0/server/backups");
  expect(started.status).toBe(202);
  await t.server.backups.settled();
  return { admin, ivy, sam, ivyId, databaseId, set: started.body.name as string, kept, changing, going };
}

/**
 * Then, written only to the live file: Changing changed, Going deleted, and
 * Later made. The set is restored, so those are only in the replaced file.
 * Returns the replaced file's name and Later's ID.
 */
async function writeThenRestore(notes: Notes): Promise<{ replaced: string; later: string }> {
  const { admin, databaseId } = notes;
  const changing = await admin.api("GET", `${base(databaseId)}/documents/${notes.changing}`);
  expect((await admin.api("PUT", `${base(databaseId)}/documents/${notes.changing}`, { content: { title: "Changed" } }, { "if-match": etag(changing) })).status).toBe(200);
  const going = await admin.api("GET", `${base(databaseId)}/documents/${notes.going}`);
  expect((await admin.api("DELETE", `${base(databaseId)}/documents/${notes.going}`, undefined, { "if-match": etag(going) })).status).toBe(200);
  const later = (await admin.api("POST", `${base(databaseId)}/documents`, { content: { title: "Later" } })).body.id as string;
  const restored = await admin.api("POST", `/api/v0/server/backups/${notes.set}/restore`, { databaseId });
  expect(restored.status).toBe(200);
  return { replaced: (restored.body.replaced as string).slice("databases/replaced/".length), later };
}

/** Retires this server's own replica of the database, from another replica, as a peer would. */
async function retireThisReplica(databaseId: string): Promise<void> {
  const { driver } = t.server.databases;
  const handle = (t.server.databases.get(databaseId) as { handle: string }).handle;
  const { ticket } = await driver.call("replicas.register", { handle, principal: SERVER });
  const other = await driver.call("database.createFromTicket", { storage: { kind: "memory" }, principal: SERVER, ticket });
  const { instanceId } = await driver.call("database.info", { handle });
  await driver.call("replicas.retire", { handle: other.handle, principal: SERVER, instanceId });
  const { hello } = await driver.call("sync.hello", { handle: other.handle, principal: SERVER });
  await driver.call("sync.checkPeer", { handle, principal: SERVER, hello });
  const { since } = await driver.call("sync.position", { handle, principal: SERVER, sourceInstanceId: other.instanceId });
  const { batch } = await driver.call("sync.export", { handle: other.handle, principal: SERVER, since });
  await driver.call("sync.apply", { handle, principal: SERVER, batch });
  await driver.call("database.close", { handle: other.handle });
}

describe("a database's backups", () => {
  it("lists its backups in the sets and the files restores replaced, for its admins", async () => {
    const notes = await withNotes();
    const { admin, ivy, sam, databaseId, set } = notes;
    const before = await admin.api("GET", `${base(databaseId)}/backups`);
    expect(before.status).toBe(200);
    expect(before.body).toEqual({
      backups: [{ set, finishedAt: expect.any(String), bytes: expect.any(Number), instanceId: expect.any(String), ofThisReplica: true }],
      replaced: [],
      suspects: 0,
      suspectsCapped: false,
      sameClock: 0,
    });

    const { replaced } = await writeThenRestore(notes);
    const after = await admin.api("GET", `${base(databaseId)}/backups`);
    expect(after.body.backups).toEqual([{ ...before.body.backups[0], ofThisReplica: false }]);
    expect(after.body.replaced).toEqual([{ name: replaced, keptAt: expect.any(String), bytes: expect.any(Number) }]);
    expect(Date.parse(after.body.replaced[0].keptAt)).toBeLessThanOrEqual(Date.now());

    const denied = await ivy.api("GET", `${base(databaseId)}/backups`);
    expect([denied.status, denied.body.error.code]).toEqual([403, "ACCESS_DENIED"]);
    expect((await sam.api("GET", `${base(databaseId)}/backups`)).status).toBe(404);
  });
});

describe("recovering from an old file", () => {
  it("keeps each version only the old file has as a suspect, once", async () => {
    const notes = await withNotes();
    const { admin, databaseId } = notes;
    const { replaced, later } = await writeThenRestore(notes);
    const replacedPath = join(t.dataDir, "databases", "replaced", replaced);
    const before = readFileSync(replacedPath);

    const found = await admin.api("POST", `${base(databaseId)}/recover`, { replaced });
    expect(found.status).toBe(200);
    expect(found.body).toEqual({ suspects: 3, known: expect.any(Number), seen: 0 });
    expect(t.logs).toContainEqual(expect.stringMatching(new RegExp(`^Database ${databaseId} \\("Notes"\\) recovered from databases/replaced/${replaced.replaceAll(".", "\\.")} by \\S+: 3 suspects, `)));
    // The replaced file is only read: a replica is recovered from, and removed.
    expect(readFileSync(replacedPath).equals(before)).toBe(true);
    expect(readdirSync(join(t.dataDir, "recovering"))).toEqual([]);

    const again = await admin.api("POST", `${base(databaseId)}/recover`, { replaced });
    expect(again.body).toEqual({ suspects: 0, known: 0, seen: found.body.suspects + found.body.known });
    // The set's replica has nothing this replica doesn't.
    expect((await admin.api("POST", `${base(databaseId)}/recover`, { set: notes.set })).body).toMatchObject({ suspects: 0 });

    const listed = await admin.api("GET", `${base(databaseId)}/suspects`);
    expect(listed.status).toBe(200);
    const byDocument = Object.fromEntries((listed.body.suspects as { documentId: string }[]).map((suspect) => [suspect.documentId, suspect]));
    expect(byDocument[later]).toMatchObject({ reason: "absent", current: null, document: { content: { title: "Later" } } });
    expect(byDocument[later]).not.toHaveProperty("currentDocument");
    expect(byDocument[notes.changing]).toMatchObject({
      reason: "concurrent",
      current: expect.any(String),
      document: { content: { title: "Changed" } },
      currentDocument: { content: { title: "Changing" } },
    });
    expect(byDocument[notes.going]).toMatchObject({ reason: "deleted", document: { deleted: true }, currentDocument: { content: { title: "Going" } } });
    expect(listed.body.next).toBeNull();
    expect((await admin.api("GET", `${base(databaseId)}/backups`)).body).toMatchObject({ suspects: 3, suspectsCapped: false });
    const paged = await admin.api("GET", `${base(databaseId)}/suspects?limit=2`);
    expect(paged.body.suspects).toHaveLength(2);
    const rest = await admin.api("GET", `${base(databaseId)}/suspects?limit=2&after=${encodeURIComponent(paged.body.next)}`);
    expect(rest.body).toMatchObject({ next: null, suspects: [expect.anything()] });
  });

  it("refuses a backup of this replica, a damaged one, ones it doesn't have, and people who don't admin the database", async () => {
    const notes = await withNotes();
    const { admin, ivy, sam, databaseId, set } = notes;
    const self = await admin.api("POST", `${base(databaseId)}/recover`, { set });
    expect([self.status, self.body.error.code]).toEqual([409, "RECOVER_REFUSED"]);
    expect((await admin.api("POST", `${base(databaseId)}/recover`, { set: "2020-01-01T00-00-00Z" })).status).toBe(404);
    expect((await admin.api("POST", `${base(databaseId)}/recover`, { replaced: "../server.cromdb" })).status).toBe(404);
    expect((await admin.api("POST", `${base(databaseId)}/recover`, { set, replaced: "x" })).status).toBe(400);
    expect((await admin.api("POST", `${base(databaseId)}/recover`, {})).status).toBe(400);
    const denied = await ivy.api("POST", `${base(databaseId)}/recover`, { set });
    expect([denied.status, denied.body.error.code]).toEqual([403, "ACCESS_DENIED"]);
    expect((await sam.api("POST", `${base(databaseId)}/recover`, { set })).status).toBe(404);

    await writeThenRestore(notes);
    const folder = join(t.backupsDir, set, "databases");
    const path = join(folder, readdirSync(folder)[0] ?? "");
    const bytes = readFileSync(path);
    bytes[100] = (bytes[100] ?? 0) ^ 0xff;
    writeFileSync(path, bytes);
    const damaged = await admin.api("POST", `${base(databaseId)}/recover`, { set });
    expect([damaged.status, damaged.body.error.code]).toEqual([409, "RECOVER_REFUSED"]);
    expect(damaged.body.error.message).toMatch(/doesn't match its manifest/);
  });
});

describe("suspects", () => {
  async function withSuspects() {
    const notes = await withNotes();
    const { replaced, later } = await writeThenRestore(notes);
    expect((await notes.admin.api("POST", `${base(notes.databaseId)}/recover`, { replaced })).body.suspects).toBe(3);
    const listed = (await notes.admin.api("GET", `${base(notes.databaseId)}/suspects`)).body.suspects as { key: string; documentId: string; current: string | null }[];
    const of = (id: string) => listed.find((suspect) => suspect.documentId === id) as { key: string; current: string | null };
    return { ...notes, later: of(later), changed: of(notes.changing), deleted: of(notes.going), laterId: later };
  }
  const at = (databaseId: string, key: string, what: string) => `${base(databaseId)}/suspects/${encodeURIComponent(key)}/${what}`;

  it("are accepted, as they are or with merged content, by the database's admins", async () => {
    const s = await withSuspects();
    const { admin, databaseId } = s;
    expect((await admin.api("POST", at(databaseId, s.later.key, "accept"), {})).status).toBe(200);
    expect((await admin.api("GET", `${base(databaseId)}/documents/${s.laterId}`)).body.content).toEqual({ title: "Later" });

    const stale = await admin.api("POST", at(databaseId, s.changed.key, "accept"), { ifVersion: "not-it" });
    expect([stale.status, stale.body.error.code]).toEqual([412, "STALE_VERSION"]);
    const staleContent = await admin.api("POST", at(databaseId, s.changed.key, "accept-content"), { ifVersion: "not-it", content: { title: "x" } });
    expect([staleContent.status, staleContent.body.error.code]).toEqual([412, "STALE_VERSION"]);
    const merged = await admin.api("POST", at(databaseId, s.changed.key, "accept-content"), { ifVersion: s.changed.current, content: { title: "Changing, then Changed" } });
    expect(merged.status).toBe(200);
    expect((await admin.api("GET", `${base(databaseId)}/documents/${s.changing}`)).body.content).toEqual({ title: "Changing, then Changed" });
    const decided = await admin.api("POST", at(databaseId, s.changed.key, "accept"), { ifVersion: s.changed.current });
    expect([decided.status, decided.body.error.code]).toEqual([404, "NOT_FOUND"]);

    const deletion = await admin.api("POST", at(databaseId, s.deleted.key, "accept-content"), { ifVersion: s.deleted.current, content: { title: "x" } });
    expect([deletion.status, deletion.body.error.code]).toEqual([400, "INVALID_INPUT"]);
    expect((await admin.api("POST", at(databaseId, s.deleted.key, "accept"), { ifVersion: s.deleted.current })).status).toBe(200);
    expect((await admin.api("GET", `${base(databaseId)}/documents/${s.going}`)).status).toBe(404);
    expect((await admin.api("GET", `${base(databaseId)}/suspects`)).body.suspects).toEqual([]);
  });

  it("are refused to people who don't admin the database, and to admins who can't write the document", async () => {
    const s = await withSuspects();
    const { admin, ivy, ivyId, databaseId } = s;
    const tries = [
      ["accept", { ifVersion: s.changed.current }],
      ["accept-content", { ifVersion: s.changed.current, content: { title: "Ivy's" } }],
      ["discard", undefined],
    ] as const;
    // Ivy writes, but doesn't admin the database.
    for (const [what, body] of tries) {
      const denied = await ivy.api("POST", at(databaseId, s.changed.key, what), body);
      expect([denied.status, denied.body.error.code], what).toEqual([403, "ACCESS_DENIED"]);
    }
    expect((await ivy.api("GET", `${base(databaseId)}/suspects`)).status).toBe(403);
    expect((await s.sam.api("GET", `${base(databaseId)}/suspects`)).status).toBe(404);
    // Ivy admins it, but writes nothing.
    const acl = await admin.api("GET", `${base(databaseId)}/acl`);
    const { admins, readers, noAccess } = acl.body as { admins: string[]; readers: string[]; noAccess: string[] };
    const others = (list: string[]) => list.filter((id) => id !== ivyId);
    const saved = await admin.api("PUT", `${base(databaseId)}/acl`, { admins: [...admins, ivyId], creators: others(admins), writers: others(admins), readers, noAccess }, { "if-match": etag(acl) });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    for (const [what, body] of tries.slice(0, 2)) {
      const denied = await ivy.api("POST", at(databaseId, s.changed.key, what), body);
      expect([denied.status, denied.body.error.code], what).toEqual([403, "ACCESS_DENIED"]);
    }
    expect((await ivy.api("GET", `${base(databaseId)}/suspects`)).body.suspects).toHaveLength(3);
  });

  it("are discarded by the database's admins, and never offered again", async () => {
    const s = await withSuspects();
    const { admin, databaseId } = s;
    expect((await admin.api("POST", at(databaseId, s.later.key, "discard"))).status).toBe(204);
    expect((await admin.api("POST", at(databaseId, s.later.key, "discard"))).status).toBe(404);
    expect((await admin.api("GET", `${base(databaseId)}/documents/${s.laterId}`)).status).toBe(404);
    const replaced = readdirSync(join(t.dataDir, "databases", "replaced"))[0] ?? "";
    expect((await admin.api("POST", `${base(databaseId)}/recover`, { replaced })).body).toMatchObject({ suspects: 0 });
    expect((await admin.api("GET", `${base(databaseId)}/suspects`)).body.suspects).toHaveLength(2);
  });

  it("aren't decided on a replica that takes no changes", async () => {
    const s = await withSuspects();
    const { admin, databaseId } = s;
    await retireThisReplica(databaseId);
    for (const [what, body] of [
      ["accept", { ifVersion: s.changed.current }],
      ["accept-content", { ifVersion: s.changed.current, content: { title: "No" } }],
    ] as const) {
      const refused = await admin.api("POST", at(databaseId, s.changed.key, what), body);
      expect([refused.status, refused.body?.error?.code], what).toEqual([409, "READ_ONLY"]);
    }
    // Still listed. Discarding only drops a suspect, which this replica keeps to itself, so that still works.
    expect((await admin.api("GET", `${base(databaseId)}/suspects`)).body.suspects).toHaveLength(3);
    expect((await admin.api("POST", at(databaseId, s.later.key, "discard"))).status).toBe(204);
  });
});

describe("a replica that takes no changes", () => {
  it("is skipped by backups and by maintenance, saying why, not failing", async () => {
    const { admin, databaseId } = await withNotes();
    await retireThisReplica(databaseId);
    const started = await admin.api("POST", "/api/v0/server/backups");
    await t.server.backups.settled();
    expect(t.server.backups.last).toMatchObject({ ok: true, name: started.body.name });
    const manifest = t.server.backups.set(started.body.name)?.manifest;
    expect(manifest?.files.some((file) => file.databaseId === databaseId)).toBe(false);
    expect(manifest?.skipped).toEqual([{ databaseId, name: "Notes", reason: expect.stringMatching(/^This replica is retired, read-only for good, and the engine backs up no such replica/) }]);
    await t.server.maintenance.runNow();
    const status = await admin.api("GET", "/api/v0/server/status");
    expect(status.body.maintenance.databases.find((entry: { databaseId: string }) => entry.databaseId === databaseId)).toMatchObject({
      ok: true,
      skipped: "it is read-only for good, so there is nothing to purge",
    });
    expect(t.logs.filter((line) => line.includes(" failed"))).toEqual([]);
  });
});

/** Backs up now, and returns the set's name once it is finished. */
async function backUp(browser: TestBrowser): Promise<string> {
  const started = await browser.api("POST", "/api/v0/server/backups");
  expect(started.status).toBe(202);
  await t.server.backups.settled();
  return started.body.name as string;
}

/** The sets' names, newest first. */
async function setNames(browser: TestBrowser): Promise<string[]> {
  return ((await browser.api("GET", "/api/v0/server/backups")).body.sets as { name: string }[]).map((set) => set.name);
}

describe("the backups of a replica that takes no changes", () => {
  it("keep its newest backupKeep sets past the count until it is live again, while other sets prune", async () => {
    const { databaseId } = await withNotes();
    await t.restart(async () => {
      expectExit(await runMain(["config", "set", "backupKeep", "2", "--data", t.dataDir]), 0);
    });
    const admin = t.browser();
    await admin.login(h, h.users.admin);
    const [first] = await setNames(admin);
    const second = await backUp(admin);
    await retireThisReplica(databaseId);
    const after: string[] = [];
    for (let n = 0; n < 3; n++) after.push(await backUp(admin));
    // The two sets that hold Notes stay; of the three without it, only the newest two do.
    expect(await setNames(admin)).toEqual([after[2], after[1], second, first]);
    const copy = { databaseId, name: "Notes", cause: "read-only", state: "retired", reason: expect.stringMatching(/^This replica is retired/), kept: 2, sets: [second, first] };
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([copy]);
    expect((await admin.api("GET", "/api/v0/server/status")).body.backups.skippedDatabases).toEqual([copy]);
    expect(t.logs).toContain(`Kept the backup ${second} beyond backupKeep: it holds the last backups of "Notes" (retired), which the newest backup skipped`);
    expect(t.logs).toContain(`Removed the backup ${after[0]}: only the newest 2 are kept (backupKeep)`);

    // Restored, it can change again, but its sets stay kept until a newer set holds it.
    expect((await admin.api("POST", `/api/v0/server/backups/${second}/restore`, { databaseId })).status).toBe(200);
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([{ ...copy, cause: "other", state: null }]);
    const last = await backUp(admin);
    expect(await setNames(admin)).toEqual([last, after[2]]);
    expect((await admin.api("GET", "/api/v0/server/status")).body.backups.skippedDatabases).toEqual([]);
    // A restart and six backups: 5.8 s on a Windows runner, 48 s on one with a slow disk.
  }, 120_000);

  it("are counted as none kept when no set holds it", async () => {
    const { admin, databaseId, set } = await withNotes();
    await retireThisReplica(databaseId);
    // Kept only once the newest set skipped it.
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([]);
    await backUp(admin);
    const skipped = { databaseId, name: "Notes", cause: "read-only", state: "retired", reason: expect.any(String) };
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([{ ...skipped, kept: 1, sets: [set] }]);
    rmSync(join(t.backupsDir, set), { recursive: true });
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([{ ...skipped, kept: 0, sets: [] }]);
  });
});

describe("the backups of a database the server couldn't open", () => {
  it("keep its newest backupKeep sets past the count until a set holds it again", async () => {
    const { databaseId } = await withNotes();
    const file = join(t.dataDir, "databases", t.server.serverDb.databases().find((entry) => entry.databaseId === databaseId)?.file ?? "");
    const aside = tempDir();
    await t.restart(async () => {
      expectExit(await runMain(["config", "set", "backupKeep", "2", "--data", t.dataDir]), 0);
      copyFileSync(file, aside.join("notes.cromdb"));
      rmSync(file);
    });
    let admin = t.browser();
    await admin.login(h, h.users.admin);
    const [first] = await setNames(admin);
    const after: string[] = [];
    for (let n = 0; n < 3; n++) after.push(await backUp(admin));
    expect(await setNames(admin)).toEqual([after[2], after[1], first]);
    const skipped = { databaseId, name: "Notes", cause: "unavailable", state: null, reason: expect.any(String), kept: 1, sets: [first] };
    expect((await admin.api("GET", "/api/v0/server/status")).body.backups.skippedDatabases).toEqual([skipped]);

    // Its file back: the next set holds it, and the old one prunes.
    await t.restart(async () => {
      copyFileSync(aside.join("notes.cromdb"), file);
    });
    aside.remove();
    admin = t.browser();
    await admin.login(h, h.users.admin);
    const back = await backUp(admin);
    expect(await setNames(admin)).toEqual([back, after[2]]);
    expect((await admin.api("GET", "/api/v0/server/backups")).body.skippedDatabases).toEqual([]);
  }, 120_000);
});

describe("what every route here refuses", () => {
  it("needs a session, takes only JSON bodies up to 1 MB, and checks bodies and the query", async () => {
    const { admin, databaseId } = await withNotes();
    const pathOf = (path: string) => path.replace("{databaseId}", databaseId).replace("{key}", "k");
    for (const route of RECOVERY_ROUTES) {
      const anonymous = await t.browser().request(pathOf(route.path), { method: route.method.toUpperCase() });
      expect(anonymous.status, route.operationId).toBe(401);
      if (route.method === "get") continue;
      const text = await admin.request(pathOf(route.path), { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" });
      expect(text.status, route.operationId).toBe(415);
      const large = await admin.request(pathOf(route.path), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ content: { x: "x".repeat(1024 * 1024) } }) });
      expect(large.status, route.operationId).toBe(413);
    }
    for (const what of ["accept", "accept-content"]) {
      const response = await admin.api("POST", `${base(databaseId)}/suspects/k/${what}`, { ifVersion: 7, extra: 1 });
      expect([response.status, response.body.error.code], what).toEqual([400, "INVALID_INPUT"]);
    }
    const query = await admin.api("GET", `${base(databaseId)}/suspects?limit=0`);
    expect([query.status, query.body.error.code]).toEqual([400, "INVALID_INPUT"]);
    const unknown = await admin.api("POST", `${base(databaseId)}/suspects/k/accept-content`, { content: { title: "x" } });
    expect([unknown.status, unknown.body.error.code]).toEqual([404, "NOT_FOUND"]);
  });
});

describe("access lists other than the ones in force", () => {
  it("are none usually, and for the database's admins only", async () => {
    const { admin, ivy, sam, databaseId } = await withNotes();
    const found = await admin.api("GET", `${base(databaseId)}/access-differences`);
    expect([found.status, found.body]).toEqual([200, { differences: [] }]);
    expect((await admin.api("POST", `${base(databaseId)}/access-differences/dismiss`)).status).toBe(204);
    for (const [method, path] of [["GET", "access-differences"], ["POST", "access-differences/dismiss"]] as const) {
      expect((await ivy.api(method, `${base(databaseId)}/${path}`)).status, path).toBe(403);
      expect((await sam.api(method, `${base(databaseId)}/${path}`)).status, path).toBe(404);
    }
  });
});

describe("while a restore holds the database", () => {
  it("every route here answers 503 DATABASE_RESTORING", async () => {
    const { admin, databaseId, set } = await withNotes();
    const { databases } = t.server;
    const restoring = databases.restoring.bind(databases);
    databases.restoring = (id: string, handle?: string) => id === databaseId || restoring(id, handle);
    try {
      for (const [method, path, body] of [
        ["GET", `${base(databaseId)}/backups`],
        ["POST", `${base(databaseId)}/recover`, { set }],
        ["GET", `${base(databaseId)}/suspects`],
        ["POST", `${base(databaseId)}/suspects/k/accept`, {}],
        ["POST", `${base(databaseId)}/suspects/k/accept-content`, { content: {} }],
        ["POST", `${base(databaseId)}/suspects/k/discard`],
        ["POST", `${base(databaseId)}/adopt`],
        ["POST", `${base(databaseId)}/old-file/done`],
        ["GET", `${base(databaseId)}/access-differences`],
        ["POST", `${base(databaseId)}/access-differences/dismiss`],
      ] as [string, string, unknown?][]) {
        const response = await admin.api(method, path, body);
        expect([response.status, response.body.error?.code], `${method} ${path}`).toEqual([503, "DATABASE_RESTORING"]);
      }
    } finally {
      databases.restoring = restoring;
    }
  });
});

describe("making a backup the live replica", () => {
  it("adopts a backup put in place by hand, for server admins only", async () => {
    const { admin, ivy, databaseId } = await withNotes();
    const refused = await admin.api("POST", `${base(databaseId)}/adopt`);
    expect([refused.status, refused.body.error.code]).toEqual([409, "ADOPT_REFUSED"]);

    // A backup of the database, put in place of its file with the server stopped.
    const scratch = tempDir();
    try {
      const { driver } = t.server.databases;
      const state = t.server.databases.get(databaseId) as { handle: string; record: { file: string } };
      const backup = join(scratch.path, "backup.cromdb");
      await driver.call("database.backup", { handle: state.handle, principal: SERVER, target: { kind: "sqlite", path: backup } });
      const { instanceId: old } = await driver.call("database.info", { handle: state.handle });
      await t.restart(async () => {
        copyFileSync(backup, join(t.dataDir, "databases", state.record.file));
      });
      const again = t.browser();
      expect((await again.login(h, h.users.admin)).status).toBe(302);
      expect((await again.api("GET", base(databaseId))).body.state).toBe("backup");
      const written = await again.api("POST", `${base(databaseId)}/documents`, { content: { title: "No" } });
      expect([written.status, written.body.error.code]).toEqual([409, "READ_ONLY"]);

      const ivyAgain = t.browser();
      expect((await ivyAgain.login(h, h.users.invited)).status).toBe(302);
      expect((await ivyAgain.api("POST", `${base(databaseId)}/adopt`)).status).toBe(403);
      void ivy;

      const adopted = await again.api("POST", `${base(databaseId)}/adopt`);
      expect(adopted.status).toBe(200);
      expect(adopted.body).toEqual({ instanceId: expect.any(String), retired: old });
      expect((await again.api("GET", base(databaseId))).body.state).toBe("ok");
      expect((await again.api("POST", `${base(databaseId)}/documents`, { content: { title: "Yes" } })).status).toBe(201);
      expect(t.logs).toContainEqual(expect.stringMatching(new RegExp(`^Database ${databaseId} \\("Notes"\\) made the live replica by `)));
      expect((await again.api("GET", `${base(`not-a-database`)}/backups`)).status).toBe(404);
      expect((await again.api("POST", `${base(`not-a-database`)}/adopt`)).status).toBe(404);
    } finally {
      scratch.remove();
    }
  });
});
