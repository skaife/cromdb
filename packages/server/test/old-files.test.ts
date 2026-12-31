// An old database file put back in a server's data directory: found at the
// next start by its bookmark (bookmarks.ts), used on under a new identity,
// and shown until it is dealt with. Real servers, on real files.

import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Driver } from "@cromdb/driver";
import { createLevel4Driver } from "@cromdb/driver-level-4";
import { Bookmarks } from "../src/bookmarks.js";
import { main } from "../src/cli/main.js";
import { SERVER_PRINCIPAL } from "../src/directory/directory.js";
import { startServer, type RunningServer } from "../src/server.js";
import { adminOf, approveAll, newDatabase, syncNow, titleOf, until, writeDocument } from "./deployment.js";
import { fakeHarness, PUBLIC_URL, seen, startTestServer, TestBrowser, type LoginHarness, type TestServer } from "./harness.js";
import { scriptedIo, tempDir } from "./helpers.js";

vi.setConfig({ testTimeout: 60_000 });

let h: LoginHarness;
const cleanUp: (() => unknown)[] = [];

beforeAll(async () => {
  h = await fakeHarness();
});
afterAll(async () => {
  await h.close();
  for (const status of [204, 403, 404, 409]) expect(seen).toContain(`oldFileDone ${status}`);
});
afterEach(async () => {
  for (const done of cleanUp.splice(0).reverse()) await done();
});

async function newServer(options: Parameters<typeof startTestServer>[1] = {}): Promise<TestServer> {
  const server = await startTestServer(h, { backups: true, ...options });
  cleanUp.push(() => server.close());
  return server;
}

/** Alpha and Beta with "Shared" on both, made on Beta (its home, which also runs the link), and one document synced. */
async function pair(beta: Parameters<typeof startTestServer>[1] = {}) {
  const a = await newServer({ serverName: "Alpha" });
  const adminA = await adminOf(a);
  const b = await newServer({ join: a.server.url, serverName: "Beta", ...beta });
  await until(() => b.server.joiner?.view().state === "waiting", "the join request");
  await approveAll(a, adminA, b);
  const adminB = await adminOf(b);
  const aId = a.server.peers.serverId;
  const id = await newDatabase(adminB, "Shared");
  expect((await adminB.api("POST", `/api/v0/server/databases/${id}/add`, { serverId: aId })).status).toBe(200);
  const doc = await writeDocument(adminB, id, "Synced");
  await syncNow(adminB, aId);
  expect(await titleOf(adminA, id, doc)).toBe("Synced");
  return { a, b, adminA, adminB, aId, id, doc };
}

const fileOf = (server: TestServer, id: string) => join(server.dataDir, "databases", server.server.databases.get(id)?.record.file ?? "");
const instanceOf = async (server: RunningServer, id: string) => {
  const state = server.databases.get(id);
  if (state?.status !== "open") throw new Error(`Not open: ${state?.status === "unavailable" ? state.reason : "missing"}`);
  return (await server.databases.driver.call("database.info", { handle: state.handle })).instanceId;
};
const statusOf = async (admin: TestBrowser) => (await admin.api("GET", "/api/v0/server/status")).body;
const database = async (admin: TestBrowser, id: string) => (await admin.api("GET", `/api/v0/databases/${id}`)).body;

/** Keeps a copy of a file or folder of a stopped server, and puts it back later. */
function keep(path: string): () => void {
  const dir = tempDir();
  cleanUp.push(() => dir.remove());
  cpSync(path, dir.join("kept"), { recursive: true });
  return () => {
    rmSync(path, { recursive: true, force: true });
    for (const suffix of ["-wal", "-shm"]) rmSync(path + suffix, { force: true });
    cpSync(dir.join("kept"), path, { recursive: true });
  };
}

describe("one old file put back", () => {
  it("on a server others sync with: found at the start, used on at once, shown, and brought up to date with one button", async () => {
    const { a, b, adminA, aId, id, doc } = await pair();
    let putBack = () => {};
    await b.restart(async () => void (putBack = keep(fileOf(b, id))));
    let admin = await adminOf(b);
    const was = await instanceOf(b.server, id);
    const later = await writeDocument(admin, id, "Seen by Alpha");
    await syncNow(admin, aId);
    const unseen = await writeDocument(admin, id, "Lost with the newer file");

    await b.restart(async () => putBack());
    // From the first moment, before anything reached Alpha.
    admin = await adminOf(b);
    expect(await instanceOf(b.server, id)).not.toBe(was);
    const onOld = await writeDocument(admin, id, "Saved on the old file");
    const shown = await database(admin, id);
    expect(shown).toMatchObject({ state: "ok", syncPending: false, oldFile: { found: "data", newReplicaAt: null, replaced: null } });
    expect(Date.parse(shown.oldFile.fileChangeAt)).toBeLessThan(Date.parse(shown.oldFile.lastKnownAt));
    expect((await statusOf(admin)).databases).toMatchObject({ oldFiles: [{ databaseId: id, name: "Shared", shared: true }], rewound: [] });
    expect(b.logs).toContainEqual(expect.stringMatching(/^Database .+ \("Shared"\): an old file of it was put back \(its change log ends at \d+, but the bookmark was made at \d+\)\. Its last change is from .+ goes on with that file as instance /));
    expect((await titleOf(admin, id, later)) ?? null).toBeNull();

    // Alpha takes nothing from it, and the access lists wait for the new replica.
    const round = await syncNow(admin, aId);
    expect(round.body.databases).toEqual([expect.objectContaining({ databaseId: id, error: expect.objectContaining({ failure: "refused" }) })]);
    expect((await titleOf(adminA, id, onOld)) ?? null).toBeNull();
    const acl = await admin.api("GET", `/api/v0/databases/${id}/acl`);
    const { admins, creators, writers, readers, noAccess } = acl.body;
    const refused = await admin.api("PUT", `/api/v0/databases/${id}/acl`, { admins, creators, writers, readers, noAccess }, { "if-match": acl.headers.get("etag") ?? "" });
    expect([refused.status, refused.body.error.code]).toEqual([409, "NOT_ALLOWED"]);
    const early = await admin.api("POST", `/api/v0/databases/${id}/old-file/done`);
    expect([early.status, early.body.error.code]).toEqual([409, "NOT_ALLOWED"]);

    // Still shown, the same notice, after another start.
    await b.restart();
    admin = await adminOf(b);
    expect((await database(admin, id)).oldFile).toEqual(shown.oldFile);
    expect(await titleOf(admin, id, onOld)).toBe("Saved on the old file");

    // One button: it joins Alpha's replica again with all it holds.
    const made = await admin.api("POST", `/api/v0/server/databases/${id}/new-replica`);
    expect(made.body).toMatchObject({ delivery: "now", joined: true, replaced: null });
    expect((await database(admin, id)).oldFile).toBeNull();
    expect((await statusOf(admin)).databases.oldFiles).toEqual([]);
    expect(await titleOf(admin, id, later)).toBe("Seen by Alpha");
    expect(await titleOf(adminA, id, onOld)).toBe("Saved on the old file");
    expect((await admin.api("GET", `/api/v0/databases/${id}/suspects`)).body.suspects).toEqual([]);
    expect((await syncNow(admin, aId)).body.databases).toEqual([expect.objectContaining({ databaseId: id, error: null })]);
    expect(await titleOf(adminA, id, doc)).toBe("Synced");
    // Honestly gone: only the newer file, which someone replaced, had it.
    expect((await titleOf(admin, id, unseen)) ?? null).toBeNull();
    void a;
  });

  it("on a server alone: everything works, and a server admin ends the notice", async () => {
    const a = await newServer();
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    await writeDocument(admin, id, "First");
    let putBack = () => {};
    await a.restart(async () => void (putBack = keep(fileOf(a, id))));
    admin = await adminOf(a);
    const second = await writeDocument(admin, id, "Second");
    const set = await a.server.backups.run("manual");
    await a.restart(async () => putBack());
    admin = await adminOf(a);
    await writeDocument(admin, id, "Third");
    // A backup from after the file's last change still has what the file lacks.
    expect((await admin.api("POST", `/api/v0/databases/${id}/recover`, { set: set.name })).body).toMatchObject({ suspects: 1 });
    const [suspect] = (await admin.api("GET", `/api/v0/databases/${id}/suspects`)).body.suspects;
    expect(suspect).toMatchObject({ documentId: second, document: { content: { title: "Second" } } });
    expect((await statusOf(admin)).databases.oldFiles).toMatchObject([{ databaseId: id, shared: false, oldFile: { found: "data" } }]);
    const acl = await admin.api("GET", `/api/v0/databases/${id}/acl`);
    const { admins, creators, writers, readers, noAccess } = acl.body;
    expect((await admin.api("PUT", `/api/v0/databases/${id}/acl`, { admins, creators, writers, readers, noAccess }, { "if-match": acl.headers.get("etag") ?? "" })).status).toBe(200);
    expect((await admin.api("POST", `/api/v0/databases/${id}/old-file/done`)).status).toBe(204);
    expect((await database(admin, id)).oldFile).toBeNull();
    expect((await admin.api("POST", `/api/v0/databases/${id}/old-file/done`)).status).toBe(404);
  });

  it("is only for its admins and server admins to see", async () => {
    const a = await newServer();
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    const ivyId = (await admin.api("POST", "/api/v0/invitations", { email: h.users.invited.email })).body.personId;
    const acl = await admin.api("GET", `/api/v0/databases/${id}/acl`);
    const { admins, creators, writers, readers, noAccess } = acl.body;
    let putBack = () => {};
    expect((await admin.api("PUT", `/api/v0/databases/${id}/acl`, { admins, creators, writers, readers: [...readers, ivyId], noAccess }, { "if-match": acl.headers.get("etag") ?? "" })).status).toBe(200);
    await a.restart(async () => void (putBack = keep(fileOf(a, id))));
    admin = await adminOf(a);
    await writeDocument(admin, id, "Second");
    await a.restart(async () => putBack());
    admin = await adminOf(a);
    const ivy = a.browser();
    expect((await ivy.login(h, h.users.invited)).status).toBe(302);
    expect((await database(admin, id)).oldFile).not.toBeNull();
    expect((await database(ivy, id)).oldFile).toBeNull();
    expect((await ivy.api("POST", `/api/v0/databases/${id}/old-file/done`)).status).toBe(403);
  });

  it("from before a restore: found the same way", async () => {
    const a = await newServer();
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    await writeDocument(admin, id, "First");
    let putBack = () => {};
    await a.restart(async () => void (putBack = keep(fileOf(a, id))));
    admin = await adminOf(a);
    const { backups } = a.server;
    const set = await backups.run("manual");
    expect((await admin.api("POST", `/api/v0/server/backups/${set.name}/restore`, { databaseId: id })).status).toBe(200);
    expect((await database(admin, id)).oldFile).toBeNull();
    await a.restart();
    admin = await adminOf(a);
    expect((await database(admin, id)).oldFile).toBeNull();
    await a.restart(async () => putBack());
    admin = await adminOf(a);
    expect((await database(admin, id)).oldFile).toMatchObject({ found: "data" });
    await writeDocument(admin, id, "Works");
  });
});

describe("old volumes put back", () => {
  it("the data directory alone: the backups folder's bookmark shows it", async () => {
    const { b, aId, id } = await pair();
    let putBack = () => {};
    await b.restart(async () => void (putBack = keep(b.dataDir)));
    let admin = await adminOf(b);
    await syncNow(admin, aId);
    await writeDocument(admin, id, "Seen by Alpha");
    expect((await admin.api("POST", "/api/v0/invitations", { email: h.users.invited.email })).status).toBe(201);
    await syncNow(admin, aId);
    await b.restart(async () => putBack());
    admin = await adminOf(b);
    const onOld = await writeDocument(admin, id, "Saved on the old file");
    expect((await database(admin, id)).oldFile).toMatchObject({ found: "backups" });
    expect((await statusOf(admin)).databases.directoryWentBack).toBe(false);
    // The directory went back too: Alpha refuses it, so nothing syncs.
    const round = await syncNow(admin, aId);
    expect(round.body.error).toMatchObject({ failure: "refused", message: expect.stringContaining("likely restored or copied from an old file") });
    expect((await statusOf(admin)).databases.directoryWentBack).toBe(true);
    expect(await titleOf(admin, id, onOld)).toBe("Saved on the old file");
  });

  it("both, or with no backups folder: not noticed at the start, but at the first contact, and said", async () => {
    // The directory hasn't changed since the replica, so the databases sync.
    const { b, aId, id, adminA, adminB } = await pair({ backups: false });
    await syncNow(adminB, aId);
    let putBack = () => {};
    await b.restart(async () => void (putBack = keep(b.dataDir)));
    let admin = await adminOf(b);
    await writeDocument(admin, id, "Seen by Alpha");
    await syncNow(admin, aId);
    await b.restart(async () => putBack());
    admin = await adminOf(b);
    expect((await statusOf(admin)).bookmarks).toEqual({ dataProblem: null, inBackups: false, backupsProblem: null, unchecked: [] });
    expect((await database(admin, id)).oldFile).toBeNull();
    const onOld = await writeDocument(admin, id, "Saved before the first contact");
    const round = (await syncNow(admin, aId)).body;
    expect(round.databases).toEqual([expect.objectContaining({ error: expect.objectContaining({ code: "REWIND_DETECTED" }) })]);
    // This server marks its own replica from what Alpha showed it.
    expect((await database(admin, id)).state).toBe("rewound");
    expect((await statusOf(admin)).databases.rewound).toEqual([{ databaseId: id, name: "Shared" }]);
    expect(b.logs).toContainEqual(expect.stringMatching(/^Database "Shared" went back: Alpha holds changes/));
    expect(await titleOf(admin, id, onOld)).toBe("Saved before the first contact");
    expect((await titleOf(adminA, id, onOld)) ?? null).toBeNull();
  });
});

describe("what isn't an old file", () => {
  it("ten restarts offline with changes between them: nothing said, nothing lost, the same identity", async () => {
    const { b, adminA, aId, id } = await pair();
    const instance = await instanceOf(b.server, id);
    const link = b.server.peers.runLinks()[0];
    b.offline = true;
    const made: string[] = [];
    for (let i = 0; i < 10; i++) {
      await b.restart();
      // No login: its token comes from the login service, which is out of reach too.
      const state = b.server.databases.get(id);
      if (state?.status !== "open") throw new Error("not open");
      expect(b.server.peers.writesHeld(id)).toBe(false);
      const { document } = await b.server.databases.driver.call("documents.create", { handle: state.handle, principal: { id: state.record.createdBy }, content: { title: `Offline ${i}` } });
      made.push(document.id);
      expect(b.server.databases.oldFile(id)).toBeUndefined();
    }
    expect(link).toBeDefined();
    expect(await instanceOf(b.server, id)).toBe(instance);
    b.offline = false;
    const admin = await adminOf(b);
    expect((await syncNow(admin, aId)).body.databases).toEqual([expect.objectContaining({ error: null, sent: 10 })]);
    for (const [i, doc] of made.entries()) expect(await titleOf(adminA, id, doc)).toBe(`Offline ${i}`);
    expect((await adminA.api("GET", `/api/v0/databases/${id}/replicas`)).body.replicas).toHaveLength(2);
    expect(b.logs.filter((line) => /old file|bookmark/i.test(line))).toEqual([]);
  });

  it("a purge and a compact, a backup made live by hand, and a server restored from a set beside this one, sharing its backups folder", async () => {
    const a = await newServer();
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    for (let i = 0; i < 30; i++) {
      const doc = await writeDocument(admin, id, `Gone ${i}`);
      const read = await admin.api("GET", `/api/v0/databases/${id}/documents/${doc}`);
      expect((await admin.api("DELETE", `/api/v0/databases/${id}/documents/${doc}`, undefined, { "if-match": read.headers.get("etag") ?? "" })).status).toBeLessThan(300);
    }
    const set = await a.server.backups.run("manual");
    a.clockMs = 200 * 24 * 3600 * 1000;
    await a.server.maintenance.runNow();
    const state = a.server.databases.get(id);
    if (state?.status === "open") await a.server.databases.driver.call("database.compact", { handle: state.handle });
    a.clockMs = 0;
    await a.restart();
    admin = await adminOf(a);
    expect((await database(admin, id)).oldFile).toBeNull();

    // A test machine restored from the set, with the same backups folder.
    const dir = tempDir();
    cleanUp.push(() => dir.remove());
    const io = scriptedIo();
    expect(await main(["restore", "--data", dir.join("data"), "--from", join(a.backupsDir, set.name)], io), io.text()).toBe(0);
    const startTest = async () => {
      const logs: string[] = [];
      return { logs, server: await startServer({ dataDir: dir.join("data"), backupsDir: a.backupsDir, log: (line) => logs.push(line), listen: "127.0.0.1:0", updateSource: async () => [], syncTimer: false }) };
    };
    for (let i = 0; i < 2; i++) {
      const test = await startTest();
      expect(test.server.databases.oldFile(id)).toBeUndefined();
      expect(test.logs.filter((line) => /old file|bookmark/i.test(line))).toEqual([]);
      await test.server.close();
    }
    await writeDocument(admin, id, "Meanwhile");

    // The set's file put in place by hand, then made the live replica.
    const file = a.server.serverDb.databases()[0]?.file ?? "";
    await a.restart(async () => copyFileSync(join(a.backupsDir, set.name, "databases", file), join(a.dataDir, "databases", file)));
    admin = await adminOf(a);
    expect(await database(admin, id)).toMatchObject({ state: "backup", oldFile: null });
    expect((await admin.api("POST", `/api/v0/databases/${id}/adopt`)).status).toBe(200);
    await writeDocument(admin, id, "Live again");
    await a.restart();
    admin = await adminOf(a);
    expect(await database(admin, id)).toMatchObject({ state: "ok", oldFile: null });
    expect(a.logs.filter((line) => /old file/i.test(line))).toEqual([]);
  });

  it("the first start after an upgrade, which has no bookmark yet", async () => {
    const { b, id } = await pair();
    await b.restart(async () => {
      // As a data directory of 0.7.1: no folder, and no record of one.
      rmSync(join(b.dataDir, "bookmarks"), { recursive: true });
      rmSync(join(b.backupsDir, "bookmarks"), { recursive: true });
      const driver = createLevel4Driver();
      const { handle } = await driver.call("database.open", { storage: { kind: "sqlite", path: join(b.dataDir, "server.cromdb") } });
      const on = { handle, principal: SERVER_PRINCIPAL };
      const { documents } = await driver.call("documents.find", { ...on, limit: 1000 });
      for (const document of documents.filter((entry) => entry.content["type"] === "bookmarked")) await driver.call("documents.delete", { ...on, id: document.id, ifVersion: document.version });
      await driver.shutdown();
    });
    const admin = await adminOf(b);
    expect(await database(admin, id)).toMatchObject({ syncPending: false, oldFile: null });
    expect((await statusOf(admin)).bookmarks.unchecked).toEqual([]);
    await writeDocument(admin, id, "At once");
    expect(existsSync(join(b.dataDir, "bookmarks", `${id}.json`))).toBe(true);
  });
});

describe("a bookmark that is gone or damaged", () => {
  /** Beta started again with its bookmark damaged or removed, in both places. */
  async function inDoubt(damage: (path: string) => void) {
    const made = await pair();
    await made.b.restart(async () => {
      damage(join(made.b.dataDir, "bookmarks", `${made.id}.json`));
      rmSync(join(made.b.backupsDir, "bookmarks"), { recursive: true, force: true });
    });
    return { ...made, admin: await adminOf(made.b) };
  }

  it("holds the changes until another server that holds the database is reached", async () => {
    for (const damage of [(path: string) => writeFileSync(path, "{"), (path: string) => rmSync(path)]) {
      const { b, aId, id, admin } = await inDoubt(damage);
      const held = await admin.api("POST", `/api/v0/databases/${id}/documents`, { content: {} });
      expect([held.status, held.body.error.code]).toEqual([503, "SYNC_PENDING"]);
      // Another start in between changes nothing.
      await b.restart();
      const again = await adminOf(b);
      expect((await database(again, id)).syncPending).toBe(true);
      await syncNow(again, aId);
      expect((await database(again, id)).syncPending).toBe(false);
      await writeDocument(again, id, "After");
      await b.restart();
      expect(await database(await adminOf(b), id)).toMatchObject({ syncPending: false, oldFile: null });
    }
  });

  it("lets a server admin take the changes at once", async () => {
    const { b, id, admin } = await inDoubt((path) => writeFileSync(path, "{}"));
    expect((await admin.api("POST", "/api/v0/server/writes/take", { databaseId: id })).status).toBe(200);
    await writeDocument(admin, id, "Taken");
    await b.restart();
    expect((await database(await adminOf(b), id)).syncPending).toBe(false);
  });

  it("holds nothing on a server alone, which has nobody to ask: it goes on, and says so", async () => {
    const a = await newServer({ backups: false });
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    await a.restart(async () => rmSync(join(a.dataDir, "bookmarks", `${id}.json`)));
    admin = await adminOf(a);
    await writeDocument(admin, id, "Works");
    expect((await statusOf(admin)).bookmarks.unchecked).toEqual([{ databaseId: id, name: "Notes" }]);
    await a.restart();
    expect((await statusOf(await adminOf(a))).bookmarks.unchecked).toEqual([]);
  });

  it("uses the one in the backups folder when only the other is damaged", async () => {
    const { b, id } = await pair();
    await b.restart(async () => writeFileSync(join(b.dataDir, "bookmarks", `${id}.json`), ""));
    expect(await database(await adminOf(b), id)).toMatchObject({ syncPending: false, oldFile: null });
  });
});

describe("a backups folder bookmarks can't be kept in", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("runs all the same, says so on the Status page, and stops saying so", async () => {
    const a = await newServer();
    let admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    await a.restart(async () => {
      mkdirSync(join(a.backupsDir, "bookmarks"), { recursive: true });
      chmodSync(join(a.backupsDir, "bookmarks"), 0o500);
    });
    admin = await adminOf(a);
    await writeDocument(admin, id, "Works");
    await a.server.maintenance.runNow();
    expect((await statusOf(admin)).bookmarks).toMatchObject({ dataProblem: null, inBackups: true, backupsProblem: "the server isn't allowed to write there" });
    chmodSync(join(a.backupsDir, "bookmarks"), 0o700);
    await writeDocument(admin, id, "Again");
    await a.server.maintenance.runNow();
    expect((await statusOf(admin)).bookmarks.backupsProblem).toBeNull();
    expect(a.logs).toContainEqual(expect.stringMatching(/^Bookmarks are kept in .+ again$/));
  });
});

describe("a backups folder that hangs", () => {
  it.skipIf(process.platform === "win32")("holds nothing up for longer than the time it is given, and is used again once it answers", async () => {
    const a = await newServer({ backups: false });
    const id = await newDatabase(await adminOf(a), "Notes");
    const { driver } = a.server.databases;
    const state = a.server.databases.get(id);
    if (state?.status !== "open") throw new Error("not open");
    const dir = tempDir();
    cleanUp.push(() => dir.remove());
    // Opening a pipe nobody reads waits, as a network folder that is gone does.
    const pipe = dir.join("bookmarks", `${id}.${await instanceOf(a.server, id)}.json.tmp`);
    mkdirSync(dir.join("bookmarks"));
    execFileSync("mkfifo", [pipe]);
    const logs: string[] = [];
    const marks = new Bookmarks({ driver, serverDb: a.server.serverDb, folder: dir.join("data"), backupsFolder: dir.join("."), handle: () => state.handle, folderTimeoutMs: 100, now: () => new Date(), log: (line) => logs.push(line) });
    const began = Date.now();
    await marks.save(id, { backup: true });
    await marks.save(id, { backup: true });
    expect(Date.now() - began).toBeLessThan(2000);
    expect(marks.problems).toEqual({ data: null, backups: "it doesn't answer" });
    expect(logs).toHaveLength(1);
    // Someone reads it: the call that hung comes back.
    const reader = openSync(pipe, constants.O_RDONLY | constants.O_NONBLOCK);
    await until(async () => {
      await marks.save(id, { backup: true });
      return marks.problems.backups !== "it doesn't answer";
    }, "the folder to answer");
    closeSync(reader);
  });

  it("isn't what two saves at the same moment look like", async () => {
    const a = await newServer();
    const admin = await adminOf(a);
    const ids = [await newDatabase(admin, "One"), await newDatabase(admin, "Two"), await newDatabase(admin, "Three")];
    const dir = tempDir();
    cleanUp.push(() => dir.remove());
    const { databases, serverDb } = a.server;
    const marks = new Bookmarks({ driver: databases.driver, serverDb, folder: dir.join("data"), backupsFolder: dir.join("backups"), handle: (id) => databases.bookmarkHandle(id), now: () => new Date(), log: () => {} });
    await Promise.all(ids.map((id) => marks.save(id, { backup: true })));
    expect(marks.problems).toEqual({ data: null, backups: null });
    expect(readdirSync(dir.join("backups", "bookmarks"))).toHaveLength(3);
  });
});

// A power cut: the data directory exactly as it is on the disk between two
// steps, copied before and after every call the server makes to the engine
// while it works. A server is then started on every one of those replicas. Not
// on Windows, where a file SQLite has locked can't be copied.
describe.skipIf(process.platform === "win32")("a power cut at any step", () => {
  /** A driver that calls snap before and after every call, while it is set. */
  function watched(): { driver: Driver; snap: { on: (() => void) | undefined } } {
    const inner = createLevel4Driver();
    const snap: { on: (() => void) | undefined } = { on: undefined };
    const driver: Driver = Object.create(inner, {
      call: {
        value: async (...args: Parameters<Driver["call"]>) => {
          snap.on?.();
          try {
            return await inner.call(...args);
          } finally {
            snap.on?.();
          }
        },
      },
    }) as Driver;
    return { driver, snap };
  }

  /** Everything in a folder that tells one state of it from another. */
  function print(folder: string): string {
    const parts: string[] = [];
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true }).filter((item) => item.isFile())) {
      const path = join(entry.parentPath, entry.name);
      parts.push(`${path} ${readFileSync(path).toString("latin1")}`);
    }
    return parts.sort().join("\n");
  }

  function camera(server: TestServer) {
    const dir = tempDir();
    cleanUp.push(() => dir.remove());
    const shots: string[] = [];
    let last = "";
    const take = () => {
      const now = print(server.dataDir);
      if (now === last) return;
      last = now;
      const shot = dir.join(`shot-${shots.length}`);
      cpSync(server.dataDir, join(shot, "data"), { recursive: true });
      if (existsSync(server.backupsDir)) cpSync(server.backupsDir, join(shot, "backups"), { recursive: true });
      shots.push(shot);
    };
    return { shots, take };
  }

  async function onShot(shot: string, work: (server: RunningServer, browser: TestBrowser) => Promise<void>): Promise<void> {
    const server = await startServer({ dataDir: join(shot, "data"), backupsDir: join(shot, "backups"), log: () => {}, listen: "127.0.0.1:0", updateSource: async () => [], syncTimer: false });
    try {
      const browser = new TestBrowser(server.url, PUBLIC_URL);
      expect((await browser.login(h, h.users.admin)).status).toBe(302);
      await work(server, browser);
    } finally {
      await server.close();
    }
  }

  /** A server whose driver is watched, also after a restart. */
  async function watchedServer(options: Parameters<typeof startTestServer>[1] = {}) {
    let snap: { on: (() => void) | undefined } = { on: undefined };
    let next: (() => void) | undefined;
    const driver = () => {
      const made = watched();
      snap = made.snap;
      snap.on = next;
      return made.driver;
    };
    return {
      options: { ...options, driver },
      watch: (take: (() => void) | undefined) => {
        next = take;
        snap.on = take;
      },
    };
  }

  it("while an old file is given its new identity: always shown, and never taken for the file it was", async () => {
    const watch = await watchedServer();
    const a = await newServer(watch.options);
    const admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    const doc = await writeDocument(admin, id, "First");
    let putBack = () => {};
    await a.restart(async () => void (putBack = keep(fileOf(a, id))));
    const was = await instanceOf(a.server, id);
    await writeDocument(await adminOf(a), id, "Second");
    const { shots, take } = camera(a);
    await a.restart(async () => {
      putBack();
      watch.watch(take);
    });
    watch.watch(undefined);
    expect(shots.length).toBeGreaterThan(5);
    for (const shot of shots) {
      await onShot(shot, async (server, browser) => {
        expect(await instanceOf(server, id)).not.toBe(was);
        expect((await database(browser, id)).oldFile, shot).toMatchObject({ found: "data", newReplicaAt: null });
        expect(await titleOf(browser, id, doc)).toBe("First");
        await writeDocument(browser, id, "Works");
      });
    }
  });

  it("while a backup is restored in place: the database is there, never shown as an old file", async () => {
    const watch = await watchedServer();
    const a = await newServer(watch.options);
    const admin = await adminOf(a);
    const id = await newDatabase(admin, "Notes");
    const doc = await writeDocument(admin, id, "First");
    const set = await a.server.backups.run("manual");
    await writeDocument(admin, id, "Second");
    const { shots, take } = camera(a);
    watch.watch(take);
    expect((await admin.api("POST", `/api/v0/server/backups/${set.name}/restore`, { databaseId: id })).status).toBe(200);
    watch.watch(undefined);
    expect(shots.length).toBeGreaterThan(5);
    for (const shot of shots) {
      await onShot(shot, async (_server, browser) => {
        expect(await database(browser, id), shot).toMatchObject({ state: "ok", oldFile: null });
        expect(await titleOf(browser, id, doc)).toBe("First");
        await writeDocument(browser, id, "Works");
      });
    }
  });

  it("while a good replica joins again: it is there all the time, with all it holds, never shown as an old file", async () => {
    const watch = await watchedServer();
    const { b, adminB, id, doc } = await pair(watch.options);
    const { shots, take } = camera(b);
    watch.watch(take);
    expect((await adminB.api("POST", `/api/v0/server/databases/${id}/new-replica`)).status).toBe(200);
    watch.watch(undefined);
    expect(shots.length).toBeGreaterThan(5);
    for (const shot of shots) {
      await onShot(shot, async (_server, browser) => {
        expect(await database(browser, id), shot).toMatchObject({ state: "ok", oldFile: null, syncPending: false });
        const title = await titleOf(browser, id, doc);
        expect(title).toBe("Synced");
        await writeDocument(browser, id, "Works");
      });
    }
  });

  it("while an old file joins: it happened or it didn't, what was saved on it is there, and nothing looks like a rollback", async () => {
    const watch = await watchedServer();
    const { b, aId, id, doc } = await pair(watch.options);
    let putBack = () => {};
    await b.restart(async () => void (putBack = keep(fileOf(b, id))));
    let admin = await adminOf(b);
    const later = await writeDocument(admin, id, "Seen by Alpha");
    await syncNow(admin, aId);
    await b.restart(async () => putBack());
    admin = await adminOf(b);
    const onOld = await writeDocument(admin, id, "Saved on the old file");
    const goesBy = await instanceOf(b.server, id);
    const { noticedAt } = (await database(admin, id)).oldFile;
    const { shots, take } = camera(b);
    watch.watch(take);
    expect((await admin.api("POST", `/api/v0/server/databases/${id}/new-replica`)).body).toMatchObject({ joined: true });
    watch.watch(undefined);
    expect(shots.length).toBeGreaterThan(8);
    const seen = { before: 0, after: 0 };
    for (const shot of shots) {
      await onShot(shot, async (server, browser) => {
        const shown = await database(browser, id);
        expect(shown, shot).toMatchObject({ state: "ok", syncPending: false });
        expect([await titleOf(browser, id, doc), await titleOf(browser, id, onOld)]).toEqual(["Synced", "Saved on the old file"]);
        if ((await instanceOf(server, id)) === goesBy) {
          // Not yet: the same notice, and the button works again.
          seen.before++;
          expect(shown.oldFile, shot).toMatchObject({ noticedAt, newReplicaAt: null });
        } else {
          seen.after++;
          expect(shown.oldFile, shot).toBeNull();
        }
        await writeDocument(browser, id, "Works");
      });
    }
    expect(Math.min(seen.before, seen.after)).toBeGreaterThan(0);
    // Stopped half way, and pressed again.
    await b.restart();
    admin = await adminOf(b);
    expect((await admin.api("POST", `/api/v0/server/databases/${id}/new-replica`)).body).toMatchObject({ joined: true });
    expect(await titleOf(admin, id, later)).toBe("Seen by Alpha");
  });

  it("while documents are saved and synced: a good file is never shown as an old one", async () => {
    const watch = await watchedServer();
    const { b, adminB, aId, id } = await pair(watch.options);
    const { shots, take } = camera(b);
    watch.watch(take);
    await writeDocument(adminB, id, "One");
    await syncNow(adminB, aId);
    watch.watch(undefined);
    expect(shots.length).toBeGreaterThan(5);
    for (const shot of shots) {
      await onShot(shot, async (_server, browser) => {
        expect(await database(browser, id), shot).toMatchObject({ state: "ok", oldFile: null, syncPending: false });
      });
    }
  });
});
