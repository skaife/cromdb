// One button for an old database file put back on a server others sync with:
// its replica joins them again with all it holds. Real servers, on real files:
// what is saved on the old file goes out, what it missed comes in, and what
// can't be put together is an ordinary conflict; a file too old for that is
// replaced by an empty replica, with the file kept for Recover.

import { cpSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLevel4Driver } from "@cromdb/driver-level-4";
import { adminOf, approveAll, newDatabase, syncNow, titleOf, until, writeDocument } from "./deployment.js";
import { fakeHarness, startTestServer, type LoginHarness, type TestBrowser, type TestServer } from "./harness.js";
import { tempDir } from "./helpers.js";

vi.setConfig({ testTimeout: 120_000 });

const DAY_MS = 86_400_000;
/** How far every database's clock is ahead: deletions grow old at once. (The logins keep the real time.) */
let aheadMs = 0;
let h: LoginHarness;
const cleanUp: (() => unknown)[] = [];

beforeAll(async () => {
  h = await fakeHarness();
});
afterAll(() => h.close());
afterEach(async () => {
  aheadMs = 0;
  for (const done of cleanUp.splice(0).reverse()) await done();
});

/** A server and its admin, logged in again after each restart. */
interface Site {
  readonly name: string;
  readonly test: TestServer;
  readonly admin: () => TestBrowser;
  readonly id: () => string;
  /** Stops it, runs between, and starts it again. */
  restart(between?: () => void): Promise<void>;
  /** Copies its file of the database aside while stopped; the result puts it back, stopped again. */
  keepFile(databaseId: string): Promise<() => Promise<void>>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function site(name: string, join_: Site | undefined, options: Parameters<typeof startTestServer>[1] = {}): Promise<Site> {
  const driver = () => createLevel4Driver({ now: () => new Date(Date.now() + aheadMs) });
  // The same address after a restart, as the others' links to it expect.
  const test = await startTestServer(h, { backups: true, serverName: name, driver, listen: `127.0.0.1:${await freePort()}`, ...(join_ === undefined ? {} : { join: join_.test.server.url }), ...options });
  cleanUp.push(() => test.close());
  if (join_ !== undefined) {
    await until(() => test.server.joiner?.view().state === "waiting", "the join request");
    await approveAll(join_.test, join_.admin(), test);
  }
  let admin = await adminOf(test);
  const fileOf = (databaseId: string) => join(test.dataDir, "databases", test.server.databases.get(databaseId)?.record.file ?? "");
  const self: Site = {
    name,
    test,
    admin: () => admin,
    id: () => test.server.peers.serverId,
    async restart(between) {
      await test.restart(async () => between?.());
      admin = await adminOf(test);
    },
    async keepFile(databaseId) {
      const dir = tempDir();
      cleanUp.push(() => dir.remove());
      const live = fileOf(databaseId);
      await self.restart(() => cpSync(live, dir.join("kept")));
      return () =>
        self.restart(() => {
          for (const suffix of ["", "-wal", "-shm"]) rmSync(live + suffix, { force: true });
          cpSync(dir.join("kept"), live);
        });
    },
  };
  return self;
}

const shown = async (on: Site, id: string) => (await on.admin().api("GET", `/api/v0/databases/${id}`)).body;
const button = async (on: Site, id: string) => {
  const made = await on.admin().api("POST", `/api/v0/server/databases/${id}/new-replica`);
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  return made.body;
};
const suspectsOf = async (on: Site, id: string) => (await on.admin().api("GET", `/api/v0/databases/${id}/suspects`)).body.suspects;

async function change(on: Site, id: string, doc: string, title: string): Promise<void> {
  const read = await on.admin().api("GET", `/api/v0/databases/${id}/documents/${doc}`);
  const saved = await on.admin().api("PUT", `/api/v0/databases/${id}/documents/${doc}`, { content: { title } }, { "if-match": read.headers.get("etag") ?? "" });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
}

async function remove(on: Site, id: string, doc: string): Promise<void> {
  const read = await on.admin().api("GET", `/api/v0/databases/${id}/documents/${doc}`);
  const gone = await on.admin().api("DELETE", `/api/v0/databases/${id}/documents/${doc}`, undefined, { "if-match": read.headers.get("etag") ?? "" });
  expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
}

async function keepDeletions(on: Site, id: string, purgeAfterDays: number): Promise<void> {
  const read = await on.admin().api("GET", `/api/v0/databases/${id}/settings`);
  const saved = await on.admin().api("PUT", `/api/v0/databases/${id}/settings`, { name: "Shared", purgeAfterDays }, { "if-match": read.headers.get("etag") ?? "" });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
}

/** Everything a server shows of a database: for each document its title, or the titles of all its versions in conflict. */
async function everything(on: Site, id: string): Promise<Record<string, string | string[]>> {
  const found: Record<string, string | string[]> = {};
  let after: string | undefined;
  do {
    const page = (await on.admin().api("POST", `/api/v0/databases/${id}/find`, { limit: 100, ...(after === undefined ? {} : { after }) })).body;
    for (const document of page.documents) {
      const conflict = await on.admin().api("GET", `/api/v0/databases/${id}/documents/${document.id}/conflict`);
      const versions = conflict.status === 200 ? (conflict.body.versions as { document: { content: { title: string } }; deleted: boolean }[]) : [];
      found[document.id] = versions.length > 1 ? versions.map((version) => (version.deleted ? "(deleted)" : version.document.content.title)).sort() : document.content.title;
    }
    after = page.next ?? undefined;
  } while (after !== undefined);
  return found;
}

/** Rounds over every link, until everything has been everywhere. */
async function syncAll(sites: readonly Site[], rounds = 3): Promise<void> {
  for (let round = 0; round < rounds; round++) {
    for (const one of sites) {
      for (const link of one.test.server.peers.runLinks()) {
        const done = await syncNow(one.admin(), link.peer);
        expect(done.body.error ?? null, `${one.name}: ${JSON.stringify(done.body)}`).toBeNull();
      }
    }
  }
}

/** Every server holds the same, takes changes, and has nothing left to say. */
async function allSettled(sites: readonly Site[], id: string): Promise<Record<string, string | string[]>> {
  const [first, ...rest] = await Promise.all(sites.map((one) => everything(one, id)));
  for (const other of rest) expect(other).toEqual(first);
  for (const one of sites) {
    expect(await shown(one, id), one.name).toMatchObject({ state: "ok", syncPending: false, oldFile: null, newReplica: null });
    expect(await suspectsOf(one, id), one.name).toEqual([]);
    const status = (await one.admin().api("GET", "/api/v0/server/status")).body.databases;
    expect([status.oldFiles, status.rewound], one.name).toEqual([[], []]);
  }
  return first as Record<string, string | string[]>;
}

/** Alpha, with Beta and Gamma joined to it and running a link to it, all holding "Shared", made on Alpha. */
async function three(options: Parameters<typeof startTestServer>[1] = {}): Promise<{ alpha: Site; beta: Site; gamma: Site; all: Site[]; id: string }> {
  const alpha = await site("Alpha", undefined);
  const beta = await site("Beta", alpha, options);
  const gamma = await site("Gamma", alpha, options);
  const id = await newDatabase(alpha.admin(), "Shared");
  await syncAll([beta, gamma], 2);
  for (const one of [beta, gamma]) expect((await one.admin().api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
  await syncAll([beta, gamma], 2);
  return { alpha, beta, gamma, all: [alpha, beta, gamma], id };
}

describe("one button after an old file was put back", () => {
  // Alpha doesn't run a link, so its ticket comes in Beta's next round; Beta runs one, so its ticket comes at once.
  it.each(["Alpha", "Beta"] as const)("on %s: every server ends the same, every edit is in the document or in a conflict, and nothing is left to do", async (which) => {
    const { alpha, beta, gamma, all, id } = await three();
    const old = which === "Alpha" ? alpha : beta;
    const other = which === "Alpha" ? beta : alpha;
    const docs: string[] = [];
    for (let n = 1; n <= 10; n++) docs.push(await writeDocument(alpha.admin(), id, `Document ${n}`));
    const [a, b, c, d] = docs as [string, string, string, string];
    await syncAll([beta, gamma], 2);
    const putBack = await old.keepFile(id);

    // Two more changes on it, which the other has and Gamma doesn't.
    await change(old, id, a, "Eleventh, seen by the other");
    const twelfth = await writeDocument(old.admin(), id, "Twelfth, seen by the other");
    await syncAll([beta], 2);

    await putBack();
    expect((await shown(old, id)).oldFile).toMatchObject({ newReplicaAt: null });
    // People work on: on the old file, and elsewhere.
    await change(old, id, a, "On the old file, where the lost change was");
    await change(old, id, b, "On the old file alone");
    const fresh = await writeDocument(old.admin(), id, "New on the old file");
    await remove(old, id, c);
    await change(other, id, d, "On the other alone");
    await change(gamma, id, a, "On Gamma, which was behind");

    const made = await button(old, id);
    if (which === "Alpha") {
      expect(made).toMatchObject({ delivery: "waiting", joined: false, replaced: null });
      expect((await shown(old, id)).newReplica).toMatchObject({ fromName: expect.any(String) });
    } else {
      expect(made).toMatchObject({ delivery: "now", fromName: "Alpha", joined: true, replaced: null });
      expect((await shown(old, id)).oldFile).toBeNull();
    }
    await syncAll([beta, gamma]);
    const end = await allSettled(all, id);
    expect(end[a]).toEqual(["Eleventh, seen by the other", "On Gamma, which was behind", "On the old file, where the lost change was"]);
    expect([end[b], end[c], end[d]]).toEqual(["On the old file alone", undefined, "On the other alone"]);
    expect([end[twelfth], end[fresh]]).toEqual(["Twelfth, seen by the other", "New on the old file"]);
    expect(Object.keys(end)).toHaveLength(11);

    // Every identity the file had is retired, everywhere, and only those.
    for (const one of all) {
      const { replicas } = (await one.admin().api("GET", `/api/v0/databases/${id}/replicas`)).body;
      expect(replicas.filter((replica: { status: string }) => replica.status === "active"), one.name).toHaveLength(3);
      expect(replicas.filter((replica: { status: string }) => replica.status === "retired"), one.name).toHaveLength(2);
    }
    // And it goes on as any server does, also after a start.
    await old.restart();
    await change(old, id, b, "After all that");
    await syncAll([beta, gamma]);
    expect((await allSettled(all, id))[b]).toBe("After all that");
    expect(old.test.server.databases.replacedFiles(id)).toEqual([]);
  });

  it("twenty edits on the old file, two of them on documents changed elsewhere: eighteen simply arrive, two are conflicts", async () => {
    const { alpha, beta, gamma, all, id } = await three();
    const docs: string[] = [];
    for (let n = 0; n < 20; n++) docs.push(await writeDocument(alpha.admin(), id, `Start ${n}`));
    await syncAll([beta, gamma], 2);
    const putBack = await beta.keepFile(id);
    await writeDocument(beta.admin(), id, "Seen by Alpha");
    await syncAll([beta], 1);
    await putBack();
    for (const [n, doc] of docs.entries()) await change(beta, id, doc, `Beta ${n}`);
    for (const n of [3, 11]) await change(alpha, id, docs[n] as string, `Alpha ${n}`);
    expect(await button(beta, id)).toMatchObject({ joined: true });
    await syncAll([beta, gamma]);
    const end = await allSettled(all, id);
    for (const [n, doc] of docs.entries()) expect(end[doc]).toEqual(n === 3 || n === 11 ? [`Alpha ${n}`, `Beta ${n}`] : `Beta ${n}`);
    expect(Object.values(end)).toContain("Seen by Alpha");
  });

  it("two old files of one database, on two servers: one, then the other", async () => {
    const { alpha, beta, gamma, all, id } = await three();
    const doc = await writeDocument(alpha.admin(), id, "Start");
    await syncAll([beta, gamma], 2);
    const back = [await alpha.keepFile(id), await beta.keepFile(id)];
    await writeDocument(alpha.admin(), id, "Seen by all, from Alpha");
    await writeDocument(beta.admin(), id, "Seen by all, from Beta");
    await syncAll([beta, gamma], 2);
    for (const put of back) await put();
    await change(alpha, id, doc, "On Alpha's old file");
    await change(beta, id, doc, "On Beta's old file");
    await change(gamma, id, doc, "On Gamma");

    // Alpha says no: Gamma's replica is better than Alpha's old file.
    const refused = await beta.admin().api("POST", `/api/v0/server/databases/${id}/new-replica`);
    expect([refused.status, refused.body.error.code]).toEqual([409, "NOT_ALLOWED"]);
    expect(refused.body.error.message).toBe("Alpha is using an old file of this database itself: bring that up to date first, on Alpha, or link this server to Gamma");
    expect((await shown(beta, id)).oldFile).not.toBeNull();
    // Alpha's comes from whichever server's round can give it: Gamma's, not Beta's.
    await button(alpha, id);
    for (let round = 0; round < 3 && (await shown(alpha, id)).oldFile !== null; round++) {
      for (const one of [beta, gamma]) await syncNow(one.admin(), alpha.id());
    }
    expect((await shown(alpha, id)).oldFile).toBeNull();
    expect(await button(beta, id)).toMatchObject({ joined: true });
    await syncAll([beta, gamma]);
    const end = await allSettled(all, id);
    expect(end[doc]).toEqual(["On Alpha's old file", "On Beta's old file", "On Gamma"]);
    expect(Object.values(end)).toEqual(expect.arrayContaining(["Seen by all, from Alpha", "Seen by all, from Beta"]));
  });

  it("two old files and no other replica: they join each other", async () => {
    const alpha = await site("Alpha", undefined);
    const beta = await site("Beta", alpha);
    const id = await newDatabase(beta.admin(), "Shared");
    expect((await beta.admin().api("POST", `/api/v0/server/databases/${id}/add`, { serverId: alpha.id() })).status).toBe(200);
    const doc = await writeDocument(beta.admin(), id, "Start");
    await syncAll([beta], 2);
    const back = [await alpha.keepFile(id), await beta.keepFile(id)];
    await writeDocument(beta.admin(), id, "Lost everywhere");
    await syncAll([beta], 2);
    for (const put of back) await put();
    await change(alpha, id, doc, "On Alpha's old file");
    await change(beta, id, doc, "On Beta's old file");
    expect(await button(beta, id)).toMatchObject({ joined: true });
    await syncAll([beta]);
    // Alpha's own notice stands until its button is pressed, though they sync.
    if ((await shown(alpha, id)).oldFile !== null) {
      await button(alpha, id);
      await syncAll([beta]);
    }
    expect(await allSettled([alpha, beta], id)).toEqual({ [doc]: ["On Alpha's old file", "On Beta's old file"] });
  });

  it("a night's maintenance on the old file first: its deletions arrive, and no other server becomes stale", async () => {
    const { alpha, beta, gamma, all, id } = await three();
    await keepDeletions(alpha, id, 30);
    const docs: string[] = [];
    for (let n = 0; n < 4; n++) docs.push(await writeDocument(alpha.admin(), id, `Start ${n}`));
    const [early, late, edited] = docs as [string, string, string];
    await remove(alpha, id, early);
    await syncAll([beta, gamma], 3);
    const putBack = await beta.keepFile(id);
    await writeDocument(beta.admin(), id, "Seen by Alpha");
    await syncAll([beta], 1);
    await putBack();
    // Deleted on the old file, and purged there: what everyone had, and nothing more.
    await remove(beta, id, late);
    await change(beta, id, edited, "On the old file");
    aheadMs = 31 * DAY_MS;
    await beta.test.server.maintenance.runNow();
    const made = await button(beta, id);
    await syncAll([beta, gamma]);
    for (const one of all) expect((await shown(one, id)).state, one.name).toBe("ok");
    if (made.joined === true) {
      const end = await allSettled(all, id);
      expect([end[early], end[late], end[edited]]).toEqual([undefined, undefined, "On the old file"]);
    } else {
      // Its own maintenance removed a deletion nobody else had: an empty replica, and Recover.
      expect(made.replaced).toMatch(/^databases\/replaced\//);
      const { replaced } = (await shown(beta, id)).oldFile;
      expect((await beta.admin().api("POST", `/api/v0/databases/${id}/recover`, { replaced })).body.suspects).toBe(1);
      expect(await titleOf(alpha.admin(), id, late)).toBe("Start 1");
    }
  });

  it("a file older than deletions are kept: an empty replica takes its place, and Recover has what was saved on it", async () => {
    const { alpha, beta, gamma, all, id } = await three();
    await keepDeletions(alpha, id, 1);
    const [kept, deleted] = [await writeDocument(alpha.admin(), id, "Kept"), await writeDocument(alpha.admin(), id, "Deleted")];
    await syncAll([beta, gamma], 2);
    const putBack = await beta.keepFile(id);
    await remove(alpha, id, deleted);
    await syncAll([beta, gamma], 3);
    aheadMs = 3 * DAY_MS;
    await syncAll([beta, gamma], 2);
    await alpha.test.server.maintenance.runNow();
    await putBack();
    await change(beta, id, kept, "On the old file");
    const made = await button(beta, id);
    expect(made).toMatchObject({ delivery: "now", joined: false, replaced: expect.stringMatching(/^databases\/replaced\//) });
    const after = await shown(beta, id);
    expect(after).toMatchObject({ state: "ok", oldFile: { newReplicaAt: expect.any(String) } });
    await syncAll([beta, gamma]);
    expect(await everything(beta, id)).toEqual({ [kept]: "Kept" });
    const found = await beta.admin().api("POST", `/api/v0/databases/${id}/recover`, { replaced: after.oldFile.replaced });
    expect(found.body.suspects).toBe(2);
    expect((await suspectsOf(beta, id)).map((one: { reason: string; sameClock: boolean }) => [one.reason, one.sameClock]).sort()).toEqual([["absent", false], ["concurrent", false]]);
    // The identities the file had are retired here too.
    const { replicas } = (await alpha.admin().api("GET", `/api/v0/databases/${id}/replicas`)).body;
    expect(replicas.filter((replica: { status: string }) => replica.status === "active")).toHaveLength(3);
  });
});

/** Passes what a server sends and gets, without the hellos that servers up to 0.7.1 don't send with a ticket. */
const withoutHello: NonNullable<Parameters<typeof startTestServer>[1]>["peerFetch"] = async (input, init) => {
  const url = String(input);
  if (!url.includes("/api/v0/peer/tickets/")) return fetch(input, init);
  const { hello: _sent, ...body } = JSON.parse(String(init?.body)) as Record<string, unknown>;
  const response = await fetch(input, { ...init, body: JSON.stringify(body) });
  const { hello: _got, ...answer } = (await response.json()) as Record<string, unknown>;
  return new Response(JSON.stringify(answer), { status: response.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
};

describe("a ticket from a server that sends no hello with it", () => {
  it.each(["Alpha", "Beta"] as const)("%s joins all the same, and the first sync ends the notice", async (which) => {
    const { alpha, beta, gamma, all, id } = await three({ peerFetch: withoutHello });
    const old = which === "Alpha" ? alpha : beta;
    const doc = await writeDocument(alpha.admin(), id, "Start");
    await syncAll([beta, gamma], 2);
    const putBack = await old.keepFile(id);
    await writeDocument(old.admin(), id, "Seen by the others");
    await syncAll([beta, gamma], 2);
    await putBack();
    await change(old, id, doc, "On the old file");
    await button(old, id);
    await syncAll([beta, gamma]);
    const end = await allSettled(all, id);
    expect([end[doc], Object.keys(end).length]).toEqual(["On the old file", 2]);
    expect(old.test.server.databases.replacedFiles(id)).toEqual([]);
  });

  it.each(["Alpha", "Beta"] as const)("%s's file was too old: the first sync shows it, and an empty replica comes without anyone asking again", async (which) => {
    const { alpha, beta, gamma, all, id } = await three({ peerFetch: withoutHello });
    const [old, other] = which === "Alpha" ? [alpha, beta] : [beta, alpha];
    await keepDeletions(alpha, id, 1);
    const [kept, deleted] = [await writeDocument(alpha.admin(), id, "Kept"), await writeDocument(alpha.admin(), id, "Deleted")];
    await syncAll([beta, gamma], 2);
    const putBack = await old.keepFile(id);
    await remove(other, id, deleted);
    await syncAll([beta, gamma], 3);
    aheadMs = 3 * DAY_MS;
    await syncAll([beta, gamma], 2);
    for (const one of all) if (one !== old) await one.test.server.maintenance.runNow();
    await putBack();
    await change(old, id, kept, "On the old file");
    const made = await button(old, id);
    if (which === "Beta") expect(made).toMatchObject({ delivery: "now", joined: false, replaced: expect.any(String) });
    for (let round = 0; round < 6 && (await shown(old, id)).oldFile?.newReplicaAt == null; round++) await syncAll([beta, gamma], 1);
    const after = await shown(old, id);
    expect(after).toMatchObject({ state: "ok", newReplica: null, oldFile: { newReplicaAt: expect.any(String), replaced: expect.any(String) } });
    await syncAll([beta, gamma]);
    for (const one of all) expect(await everything(one, id), one.name).toEqual({ [kept]: "Kept" });
    expect((await old.admin().api("POST", `/api/v0/databases/${id}/recover`, { replaced: after.oldFile.replaced })).body.suspects).toBe(2);
  });
});

describe("what a sync can't settle", () => {
  /** Alpha and Gamma hold versions of one document that look the same to a sync, and have synced. */
  async function clashed() {
    // Beta's whole data directory goes back, with no backups folder to tell:
    // it writes under counts it had used, and Gamma sees that first.
    const alpha = await site("Alpha", undefined);
    const beta = await site("Beta", alpha, { backups: false });
    const gamma = await site("Gamma", alpha);
    const id = await newDatabase(alpha.admin(), "Shared");
    await syncAll([beta, gamma], 2);
    for (const one of [beta, gamma]) expect((await one.admin().api("POST", `/api/v0/server/databases/${id}/add-here`)).status).toBe(200);
    expect((await beta.admin().api("POST", `/api/v0/server/servers/${gamma.id()}/link`, { address: gamma.test.server.url })).status).toBe(200);
    const doc = await writeDocument(beta.admin(), id, "Start");
    await syncAll([beta, gamma]);
    const dir = tempDir();
    cleanUp.push(() => dir.remove());
    await beta.restart(() => cpSync(beta.test.dataDir, dir.join("kept"), { recursive: true }));
    await change(beta, id, doc, "Seen by Alpha");
    await syncNow(beta.admin(), alpha.id());
    await beta.restart(() => {
      rmSync(beta.test.dataDir, { recursive: true, force: true });
      cpSync(dir.join("kept"), beta.test.dataDir, { recursive: true });
    });
    await change(beta, id, doc, "Seen by Gamma");
    await syncNow(beta.admin(), gamma.id());
    expect([await titleOf(alpha.admin(), id, doc), await titleOf(gamma.admin(), id, doc)]).toEqual(["Seen by Alpha", "Seen by Gamma"]);

    for (let round = 0; round < 2; round++) await syncNow(gamma.admin(), alpha.id());
    const [atAlpha, atGamma] = [await suspectsOf(alpha, id), await suspectsOf(gamma, id)];
    expect(atAlpha).toEqual([expect.objectContaining({ documentId: doc, sameClock: true, fromName: "Gamma", document: expect.objectContaining({ content: { title: "Seen by Gamma" } }) })]);
    expect(atGamma).toEqual([expect.objectContaining({ documentId: doc, sameClock: true, fromName: "Alpha", document: expect.objectContaining({ content: { title: "Seen by Alpha" } }) })]);

    return { alpha, gamma, id, doc, atAlpha, atGamma };
  }

  it("two servers' versions that look the same to a sync: both are shown to admins, and one choice settles it everywhere", async () => {
    const { alpha, gamma, id, doc, atAlpha } = await clashed();
    // Chosen on Alpha: Gamma's closes by itself.
    const path = `/api/v0/databases/${id}/suspects/${encodeURIComponent(atAlpha[0].key)}`;
    expect((await alpha.admin().api("POST", `${path}/accept`, { ifVersion: atAlpha[0].current })).status).toBe(200);
    for (let round = 0; round < 2; round++) await syncNow(gamma.admin(), alpha.id());
    for (const one of [alpha, gamma]) {
      expect(await titleOf(one.admin(), id, doc), one.name).toBe("Seen by Gamma");
      expect(await suspectsOf(one, id), one.name).toEqual([]);
    }
  });

  it("keeping the one here is a change, so a replica that takes none refuses it", async () => {
    const { alpha, gamma, id, atGamma } = await clashed();
    // Alpha retires Gamma's replica, and Gamma hears of it.
    const as = (on: Site) => ({ handle: (on.test.server.databases.get(id) as unknown as { handle: string }).handle, principal: { id: "cromdb-server" } });
    const [there, here] = [alpha.test.server.databases.driver, gamma.test.server.databases.driver];
    const { instanceId: sourceInstanceId } = await there.call("database.info", { handle: as(alpha).handle });
    await there.call("replicas.retire", { ...as(alpha), instanceId: (await here.call("database.info", { handle: as(gamma).handle })).instanceId });
    await here.call("sync.checkPeer", { ...as(gamma), hello: (await there.call("sync.hello", as(alpha))).hello });
    const { since } = await here.call("sync.position", { ...as(gamma), sourceInstanceId });
    await here.call("sync.apply", { ...as(gamma), batch: (await there.call("sync.export", { ...as(alpha), since })).batch });
    const refused = await gamma.admin().api("POST", `/api/v0/databases/${id}/suspects/${encodeURIComponent(atGamma[0].key)}/discard`);
    expect([refused.status, refused.body.error?.code]).toEqual([409, "READ_ONLY"]);
    expect(await suspectsOf(gamma, id)).toHaveLength(1);
  });

  it("access lists changed on the file alone: the others' are in force, and its admins see what it had until they say so", async () => {
    const { alpha, beta, gamma, all, id } = await three();
    const lists = async (on: Site) => {
      const { admins, creators, writers, readers, noAccess } = (await on.admin().api("GET", `/api/v0/databases/${id}/acl`)).body;
      return { admins, creators, writers, readers, noAccess };
    };
    const before = await lists(beta);
    const read = await alpha.admin().api("GET", `/api/v0/databases/${id}/acl`);
    const saved = await alpha.admin().api("PUT", `/api/v0/databases/${id}/acl`, { ...before, readers: [...before.readers, "someone-new"] }, { "if-match": read.headers.get("etag") ?? "" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const putBack = await alpha.keepFile(id);
    await writeDocument(alpha.admin(), id, "Lost with the newer file");
    // Nobody has synced since, so only this file has the new lists.
    await alpha.restart();
    await putBack();
    await button(alpha, id);
    await syncAll([beta, gamma]);
    await allSettled(all, id);
    for (const one of all) expect(await lists(one), one.name).toEqual(before);
    const differences = (await alpha.admin().api("GET", `/api/v0/databases/${id}/access-differences`)).body.differences;
    expect(differences).toEqual([{ why: "joined", from: expect.any(String), at: expect.any(String), lists: { ...before, readers: [...before.readers, "someone-new"] } }]);
    expect((await beta.admin().api("GET", `/api/v0/databases/${id}/access-differences`)).body.differences).toEqual([]);
    expect((await alpha.admin().api("POST", `/api/v0/databases/${id}/access-differences/dismiss`)).status).toBe(204);
    expect((await alpha.admin().api("GET", `/api/v0/databases/${id}/access-differences`)).body.differences).toEqual([]);
  });
});

describe("a new identity that a server hasn't heard of", () => {
  const principal = { id: "cromdb-server" };
  const on = (one: Site, id: string) => ({ driver: one.test.server.databases.driver, handle: (one.test.server.databases.get(id) as unknown as { handle: string }).handle });
  /** What a server's replica knows of an identity. */
  async function standing(one: Site, id: string, instanceId: string): Promise<string> {
    const { driver, handle } = on(one, id);
    const { replicas } = await driver.call("replicas.list", { handle, principal });
    return replicas.find((replica) => replica.instanceId === instanceId)?.status ?? "unknown";
  }
  const lastSeq = async (one: Site, id: string) => {
    const { driver, handle } = on(one, id);
    return (await driver.call("sync.hello", { handle, principal })).hello["lastSeq"];
  };

  /**
   * Alpha is the hub for the database, with a new identity from Beta. Gamma,
   * linked to Alpha alone of those that hold it, hasn't heard, unless told.
   * Delta doesn't hold it, and brings the directory from Beta to Gamma.
   */
  async function star(told = false) {
    const { alpha, beta, gamma, id } = await three();
    const delta = await site("Delta", alpha);
    await syncAll([delta, beta, gamma], 2);
    for (const one of [beta, gamma]) expect((await delta.admin().api("POST", `/api/v0/server/servers/${one.id()}/link`, { address: one.test.server.url })).status).toBe(200);
    expect((await alpha.admin().api("POST", `/api/v0/server/databases/${id}/home/move`, { serverId: beta.id() })).status).toBe(200);
    await syncAll([beta, gamma, delta]);
    await button(alpha, id);
    for (let round = 0; round < 2; round++) await syncNow(beta.admin(), alpha.id());
    const instanceId = alpha.test.server.deployment.self?.holds[id] ?? "";
    /** Beta's news reaches Gamma's directory, and not Alpha. */
    const directoryNews = async () => {
      for (const one of [beta, gamma]) expect((await syncNow(delta.admin(), one.id())).body.error).toBeNull();
    };
    await directoryNews();
    if (told) await syncNow(gamma.admin(), alpha.id());
    expect(gamma.test.server.deployment.server(alpha.id())?.holds[id]).toBe(instanceId);
    expect(await standing(gamma, id, instanceId)).toBe(told ? "active" : "unknown");
    const { driver, handle } = on(alpha, id);
    const { hello } = await driver.call("sync.hello", { handle, principal });
    /** Alpha's hello, given to Gamma as from a server that is signed in. */
    const greet = (from = alpha.id()) => gamma.test.server.peers.hello({ serverId: from, linkId: "a-link" }, id, hello);
    /** Gamma refuses it, and holds nothing it didn't. */
    const refused = async (from?: string) => {
      const before = await lastSeq(gamma, id);
      await expect(greet(from)).rejects.toMatchObject({ code: "SYNC_REFUSED", message: expect.stringContaining("which this replica does not know") });
      expect([await standing(gamma, id, instanceId), await lastSeq(gamma, id)]).toEqual(["unknown", before]);
    };
    return { alpha, beta, gamma, id, instanceId, writer: beta.test.server.deployment.self?.holds[id] ?? "", directoryNews, greet, refused };
  }

  it("is taken in from that server's hello, when the directory says it is that server's", async () => {
    const { gamma, id, instanceId, greet } = await star();
    expect(await greet()).toMatchObject({ databaseId: id });
    expect(await standing(gamma, id, instanceId)).toBe("active");
    expect(gamma.test.logs.some((line) => line.includes(instanceId) && line.includes("Alpha's"))).toBe(true);
  });

  it("is refused once that server is removed from the deployment", async () => {
    const { alpha, beta, gamma, directoryNews, refused } = await star();
    expect((await beta.admin().api("POST", `/api/v0/server/servers/${alpha.id()}/remove`)).status).toBe(200);
    await directoryNews();
    expect(gamma.test.server.deployment.server(alpha.id())?.removed).not.toBeNull();
    // Its link is gone too; this is for a hello that comes past that.
    expect(gamma.test.server.peers.runLinks().filter((link) => link.peer === alpha.id())).toEqual([]);
    await refused();
  });

  it("is refused once the database was removed from that server, though that server's own record still names it", async () => {
    const { alpha, beta, gamma, id, instanceId, directoryNews, refused } = await star();
    expect((await beta.admin().api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: alpha.id() })).status).toBe(200);
    await directoryNews();
    expect(gamma.test.server.deployment.server(alpha.id())?.holds[id]).toBe(instanceId);
    await refused();
  });

  it("is refused when the replica that made it is retired here, or another server than its own is signed in", async () => {
    const { beta, gamma, id, writer, refused } = await star();
    await refused(beta.id());
    const { driver, handle } = on(gamma, id);
    await driver.call("replicas.retire", { handle, principal, instanceId: writer });
    await refused();
  });

  // No server can act on a removal it hasn't heard of: the same whether it
  // learned of the identity from that hello or knew it before.
  it.each([
    ["it knew the identity", true],
    ["it learned of the identity from the hello", false],
  ])("a removal that a server hasn't heard of: it takes changes until the news arrives, and keeps those (%s)", async (_name, told) => {
    const { alpha, beta, gamma, id, instanceId, directoryNews } = await star(told);
    expect((await beta.admin().api("POST", `/api/v0/server/databases/${id}/remove`, { serverId: alpha.id() })).status).toBe(200);
    const late = await writeDocument(alpha.admin(), id, "Written on Alpha after its removal");
    const round = await syncNow(gamma.admin(), alpha.id());
    expect([round.body.error, round.body.databases[0].error]).toEqual([null, null]);
    expect(await titleOf(gamma.admin(), id, late)).toBe("Written on Alpha after its removal");

    // The directory alone doesn't retire it on Gamma; Alpha drops the database as soon as it hears.
    await directoryNews();
    expect(await standing(gamma, id, instanceId)).toBe("active");
    for (let n = 0; n < 2; n++) await syncNow(beta.admin(), alpha.id());
    expect(alpha.test.server.databases.get(id)).toBeUndefined();
    expect(await standing(gamma, id, instanceId)).toBe("active");

    // Over a link to Beta, Gamma hears of the retirement itself, and Beta gets what Gamma took.
    expect((await beta.admin().api("POST", `/api/v0/server/servers/${gamma.id()}/link`, { address: gamma.test.server.url })).status).toBe(200);
    for (let n = 0; n < 2; n++) await syncNow(beta.admin(), gamma.id());
    expect(await standing(gamma, id, instanceId)).toBe("retired");
    for (const one of [beta, gamma]) expect(await titleOf(one.admin(), id, late), one.name).toBe("Written on Alpha after its removal");
  });
});
