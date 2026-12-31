// The dev server's sample data, made once with a new data directory, so the
// admin UI has something to show and its browser tests something to find:
//
//   "Sales tickets"   a few tickets with text, numbers, true/false, empty,
//                     dates (one inside a JSON value), a child, an orphan,
//                     and a document in conflict
//   "Paging"          120 small documents, for Previous and Next
//   "Conflicts"       12 documents with two versions each (the browser
//                     tests resolve three per browser and width), one with
//                     three versions (one of them deletes it), and one with
//                     a version only Ned can read
//   "Field notes"     restored from the first backup after changes made
//                     since, then recovered from the file it replaced: three
//                     suspects wait on its Backups tab (makeRecoveryData)
//   "Put back"        recovered from a replica that went back and was then
//                     written to: one suspect, whose version has the same
//                     clock as the one here (makeRecoveryData)
//   "Retired replica"    this server's replica retired from another replica, so it
//                     is read-only for good, with the banner that says so
//   "Spare replicas"    one other replica per browser test project, named for
//                     it, for each to retire its own (and "hub", which
//                     introduced "leaf")
//
// All belong to Ada Admin. Ivy gets no access, so her list stays empty; Ned
// may read and write "Conflicts" only. Documents are made through the driver
// as Ada (or Ned). Conflicts are made as servers will make them: other
// replicas, synced as "cromdb-server", change a document while this server
// changes it too, then they sync.

import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Driver } from "@cromdb/driver";
import type { RunningServer } from "../dist/index.js";

const SERVER = "cromdb-server";

interface Handle {
  readonly handle: string;
  readonly principal: { readonly id: string };
}

type Content = Record<string, unknown>;

async function make(driver: Driver, as: Handle, content: Content, fieldTypes: Record<string, "datetime"> = {}, parentId?: string): Promise<string> {
  const { document } = await driver.call("documents.create", {
    ...as,
    content: content as never,
    fieldTypes,
    ...(parentId === undefined ? {} : { parentId }),
  });
  return document.id;
}

/** Pulls everything from one replica into another, as sync does. */
async function pull(driver: Driver, from: Handle, fromInstance: string, to: Handle): Promise<void> {
  const { hello } = await driver.call("sync.hello", from);
  await driver.call("sync.checkPeer", { ...to, hello });
  for (;;) {
    const { since } = await driver.call("sync.position", { ...to, sourceInstanceId: fromInstance });
    const { batch } = await driver.call("sync.export", { ...from, since });
    if (!(await driver.call("sync.apply", { ...to, batch })).hasMore) return;
  }
}

/** A change made on another replica: by whom, and what. */
interface Side {
  readonly personId: string;
  /** New content, or "delete". */
  readonly change: Content | "delete";
  readonly readers?: string[];
  readonly writers?: string[];
}

/**
 * Makes a document conflict: each side's change is made on a replica of its
 * own (made from a ticket and synced as cromdb-server, as servers will),
 * while the server saves its own change as personId; then every replica's
 * change is synced in. One version per side, plus the server's.
 */
async function makeConflict(driver: Driver, handle: string, personId: string, id: string, ours: Content, sides: readonly Side[]): Promise<void> {
  const here = { handle, principal: { id: SERVER } };
  const { instanceId } = await driver.call("database.info", { handle });
  const replicas: { handle: string; instanceId: string }[] = [];
  for (const side of sides) {
    const { ticket } = await driver.call("replicas.register", here);
    const opened = await driver.call("database.createFromTicket", { storage: { kind: "memory" }, principal: { id: SERVER }, ticket });
    await pull(driver, here, instanceId, { handle: opened.handle, principal: { id: SERVER } });
    const as = { handle: opened.handle, principal: { id: side.personId } };
    const theirs = await driver.call("documents.get", { ...as, id });
    const ifVersion = theirs.document?.version ?? "";
    if (side.change === "delete") {
      await driver.call("documents.delete", { ...as, id, ifVersion });
    } else {
      await driver.call("documents.save", {
        ...as,
        id,
        ifVersion,
        content: side.change as never,
        ...(side.readers === undefined ? {} : { readers: side.readers }),
        ...(side.writers === undefined ? {} : { writers: side.writers }),
      });
    }
    replicas.push({ handle: opened.handle, instanceId: opened.instanceId });
  }
  // Saved twice here, so this server's version has the most edits and ranks
  // first: which version is the document doesn't depend on the clock or on
  // random instance IDs, and the data is the same in every run.
  const asPerson = { handle, principal: { id: personId } };
  for (let time = 0; time < 2; time++) {
    const current = await driver.call("documents.get", { ...asPerson, id });
    await driver.call("documents.save", { ...asPerson, id, ifVersion: current.document?.version ?? "", content: ours as never });
  }
  for (const replica of replicas) {
    await pull(driver, { handle: replica.handle, principal: { id: SERVER } }, replica.instanceId, here);
    await driver.call("database.close", { handle: replica.handle });
  }
}

export async function makeDevData(server: RunningServer, personId: string, now: Date, nedId: string, bobId: string): Promise<void> {
  const driver = server.databases.driver;

  const sales = await server.databases.create({ name: "Sales tickets", personId, now });
  const as = { handle: sales.handle, principal: { id: personId } };
  await make(driver, as, { title: "Printer jams on tray 2", status: "open", priority: 2, urgent: true, due: "2026-11-24T17:00:00.000Z", assignee: null }, { "/due": "datetime" });
  const chairs = await make(driver, as, { title: "Quote for 40 chairs", status: "open", priority: 1, customer: "Harbor Cafe" });
  const renewal = await make(
    driver,
    as,
    { title: "Renewal: Harbor Cafe", status: "open", priority: 3, contact: { name: "Rosa Diaz", phone: "555-0142", since: "2024-03-01T09:00:00.000Z" }, tags: ["renewal", "cafe"] },
    { "/contact/since": "datetime" },
  );
  await make(driver, as, { title: "Call back about the renewal", status: "open" }, {}, renewal);
  await make(driver, as, { title: "Wrong invoice address", status: "closed", priority: 2, amount: 412.5 });
  const oldParent = await make(driver, as, { title: "Office move (cancelled)", status: "closed" });
  await make(driver, as, { title: "Book the van", status: "open" }, {}, oldParent);
  const parent = await driver.call("documents.get", { ...as, id: oldParent });
  await driver.call("documents.delete", { ...as, id: oldParent, ifVersion: parent.document?.version ?? "" });
  await makeConflict(driver, sales.handle, personId, chairs, { title: "Quote for 40 chairs", status: "quoted", priority: 2, customer: "Harbor Cafe", note: "Sent the quote" }, [
    { personId, change: { title: "Quote for 40 chairs", status: "open", priority: 1, customer: "Harbor Cafe", note: "They want oak, not pine" } },
  ]);

  const paging = await server.databases.create({ name: "Paging", personId, now });
  const pagingAs = { handle: paging.handle, principal: { id: personId } };
  for (let n = 1; n <= 120; n++) {
    await make(driver, pagingAs, { title: `Item ${String(n).padStart(3, "0")}`, n, even: n % 2 === 0 });
  }

  // Conflicts to resolve. Ned may read and write here, for the version only he can read.
  const conflicts = await server.databases.create({ name: "Conflicts", personId, now });
  const conflictsAs = { handle: conflicts.handle, principal: { id: personId } };
  const { acl } = await driver.call("acl.get", conflictsAs);
  await driver.call("acl.save", {
    ...conflictsAs,
    ifVersion: acl.version,
    admins: [...acl.admins],
    creators: [...acl.creators],
    writers: [...acl.writers, nedId],
    readers: [...acl.readers, nedId],
    noAccess: [...acl.noAccess],
  });
  for (let n = 1; n <= 12; n++) {
    const title = `Conflict ${String(n).padStart(2, "0")}`;
    const id = await make(driver, conflictsAs, { title, colour: "blue", size: 3 });
    await makeConflict(driver, conflicts.handle, personId, id, { title, colour: "green", size: 3, note: "Changed here" }, [
      { personId, change: { title, colour: "red", size: 4 } },
    ]);
  }
  const three = await make(driver, conflictsAs, { title: "Three versions", step: 1 });
  await makeConflict(driver, conflicts.handle, personId, three, { title: "Three versions", step: 2, where: "here" }, [
    { personId, change: { title: "Three versions", step: 2, where: "office" } },
    { personId, change: "delete" },
  ]);
  const hidden = await make(driver, conflictsAs, { title: "A version you can't read", secret: false });
  await makeConflict(driver, conflicts.handle, personId, hidden, { title: "A version you can't read", secret: false, by: "Ada, here" }, [
    { personId, change: { title: "A version you can't read", secret: false, by: "Ada, elsewhere" } },
    { personId: nedId, change: { title: "Ned's own", secret: true }, readers: [nedId], writers: [nedId] },
  ]);

  // Access to look at: Bob may write but not read (a warning), and Ned is
  // locked out with his other boxes kept. No "*": everyone would see it.
  const team = await server.databases.create({ name: "Team access", personId, now });
  const teamAs = { handle: team.handle, principal: { id: personId } };
  await make(driver, teamAs, { title: "Who does what" });
  const teamAcl = (await driver.call("acl.get", teamAs)).acl;
  await driver.call("acl.save", {
    ...teamAs,
    ifVersion: teamAcl.version,
    admins: [...teamAcl.admins],
    creators: [...teamAcl.creators, nedId],
    writers: [...teamAcl.writers, bobId, nedId],
    readers: [...teamAcl.readers, nedId],
    noAccess: [nedId],
  });

  const notes = await server.databases.create({ name: "Field notes", personId, now });
  const notesAs = { handle: notes.handle, principal: { id: personId } };
  await make(driver, notesAs, { title: "Fence by the gate", state: "needs paint" });
  await make(driver, notesAs, { title: "Leak under the sink", state: "open" });
  await make(driver, notesAs, { title: "Spare keys", where: "drawer" });

  // Retired from another replica, as a peer would retire it, and synced back here.
  const retired = await server.databases.create({ name: "Retired replica", personId, now });
  const retiredAs = { handle: retired.handle, principal: { id: personId } };
  await make(driver, retiredAs, { title: "Still readable" });
  const here = { handle: retired.handle, principal: { id: SERVER } };
  const { ticket } = await driver.call("replicas.register", here);
  const other = await driver.call("database.createFromTicket", { storage: { kind: "memory" }, principal: { id: SERVER }, ticket });
  const there = { handle: other.handle, principal: { id: SERVER } };
  await pull(driver, here, (await driver.call("database.info", { handle: retired.handle })).instanceId, there);
  await driver.call("replicas.retire", { ...there, instanceId: (await driver.call("database.info", { handle: retired.handle })).instanceId });
  await pull(driver, there, other.instanceId, here);
  await driver.call("database.close", { handle: other.handle });

  const spare = await server.databases.create({ name: "Spare replicas", personId, now });
  await make(driver, { handle: spare.handle, principal: { id: personId } }, { title: "Copies elsewhere" });
  const spareHere = { handle: spare.handle, principal: { id: SERVER } };
  const spareInstance = (await driver.call("database.info", { handle: spare.handle })).instanceId;
  for (const name of ["chromium-desktop", "chromium-phone", "firefox-desktop", "firefox-phone", "hub"]) {
    const made = await driver.call("database.createFromTicket", {
      storage: { kind: "memory" },
      principal: { id: SERVER },
      ticket: (await driver.call("replicas.register", { ...spareHere, name })).ticket,
    });
    const madeAt = { handle: made.handle, principal: { id: SERVER } };
    await pull(driver, spareHere, spareInstance, madeAt);
    if (name === "hub") {
      // The hub introduces one more, which this replica learns of from it.
      const leaf = await driver.call("database.createFromTicket", {
        storage: { kind: "memory" },
        principal: { id: SERVER },
        ticket: (await driver.call("replicas.register", { ...madeAt, name: "leaf" })).ticket,
      });
      await pull(driver, madeAt, made.instanceId, { handle: leaf.handle, principal: { id: SERVER } });
      await driver.call("database.close", { handle: leaf.handle });
    }
    await pull(driver, madeAt, made.instanceId, spareHere);
    await driver.call("database.close", { handle: made.handle });
  }
}

/**
 * "Put back": another replica's file is copied, the replica changes a note
 * and syncs it here, and the replica, opened in its place, changes the same
 * note otherwise. Recovering from the replica, as Ada, leaves that change as a
 * suspect.
 */
async function makePutBack(server: RunningServer, personId: string, now: Date): Promise<void> {
  const driver = server.databases.driver;
  const made = await server.databases.create({ name: "Put back", personId, now });
  const here = { handle: made.handle, principal: { id: SERVER } };
  const hereInstance = (await driver.call("database.info", { handle: made.handle })).instanceId;
  const folder = mkdtempSync(join(tmpdir(), "cromdb-dev-put-back-"));
  try {
    const [path, copy] = [join(folder, "other.cromdb"), join(folder, "copy.cromdb")];
    const { ticket } = await driver.call("replicas.register", here);
    const other = await driver.call("database.createFromTicket", { storage: { kind: "sqlite", path }, principal: { id: SERVER }, ticket });
    const id = await make(driver, { handle: other.handle, principal: { id: personId } }, { title: "Ladder", where: "in the shed" });
    await pull(driver, here, hereInstance, { handle: other.handle, principal: { id: SERVER } });
    await driver.call("database.close", { handle: other.handle });
    copyFileSync(path, copy);
    const change = async (file: string, where: string) => {
      const { handle } = await driver.call("database.open", { storage: { kind: "sqlite", path: file } });
      const as = { handle, principal: { id: personId } };
      const { document } = await driver.call("documents.get", { ...as, id });
      if (document === null) throw new Error("No ladder");
      await driver.call("documents.save", { ...as, id, ifVersion: document.version, content: { title: "Ladder", where } });
      return handle;
    };
    const live = await change(path, "lent to Bob");
    await pull(driver, { handle: live, principal: { id: SERVER } }, other.instanceId, here);
    await driver.call("database.close", { handle: live });
    await driver.call("database.close", { handle: await change(copy, "in the garage") });
    await driver.call("database.recover", { handle: made.handle, principal: { id: personId }, from: { kind: "sqlite", path: copy } });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * After the first backup: "Field notes" changes (one note changed, one
 * deleted, one added), is restored from that backup, and is recovered from
 * the file the restore replaced, as Ada: those three changes wait as
 * suspects. And "Put back" (makePutBack).
 */
export async function makeRecoveryData(server: RunningServer, personId: string, now: Date): Promise<void> {
  const driver = server.databases.driver;
  const state = server.databases.list().find((entry) => entry.record.name === "Field notes");
  if (state?.status !== "open") throw new Error("No Field notes to restore");
  const as = { handle: state.handle, principal: { id: personId } };
  const { documents } = await driver.call("documents.find", { ...as, limit: 10 });
  const byTitle = (title: string) => {
    const found = documents.find((document) => document.content["title"] === title);
    if (found === undefined) throw new Error(`No note ${title}`);
    return found;
  };
  const fence = byTitle("Fence by the gate");
  await driver.call("documents.save", { ...as, id: fence.id, ifVersion: fence.version, content: { title: "Fence by the gate", state: "painted" } });
  const keys = byTitle("Spare keys");
  await driver.call("documents.delete", { ...as, id: keys.id, ifVersion: keys.version });
  await make(driver, as, { title: "Gutters", state: "clear them in spring" });

  const set = server.backups.list().at(-1);
  const folder = set === undefined ? undefined : server.backups.set(set.name)?.folder;
  if (folder === undefined) throw new Error("No backup set to restore Field notes from");
  const restored = await server.databases.restore({ from: folder, databaseId: state.record.databaseId, by: personId, now });
  const replaced = restored.replaced?.slice("databases/replaced/".length);
  const path = replaced === undefined ? undefined : server.databases.replacedPath(state.record.databaseId, replaced);
  if (path === undefined) throw new Error("The restore of Field notes replaced no file");
  await server.databases.withCopy(path, (copy) =>
    driver.call("database.recover", { handle: restored.state.handle, principal: { id: personId }, from: { kind: "sqlite", path: copy } }),
  );
  await makePutBack(server, personId, now);
}
