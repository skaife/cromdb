// An old file: someone puts an old file of a replica back in its place. The
// bookmark shows it, and the file joins the other replicas again with what it holds.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CromDBError, Session, SqliteAdapter, sync, type Database } from "../src/index.js";

export async function main(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "cromdb-example-"));
  const file = join(folder, "notes.db");
  const alice = Session.withId("alice");
  const officeAdapter = SqliteAdapter.open(":memory:");
  const office = await alice.openDatabase(officeAdapter);

  // A second replica, in a file, with a file backup taken early on.
  let adapter = SqliteAdapter.open(file);
  const laptop = await alice.openDatabase(adapter, { replicaOf: await office.registerReplica() });
  await laptop.create({ text: "before" });
  await sync(laptop, office);
  adapter.close();
  copyFileSync(file, `${file}.old`);

  adapter = SqliteAdapter.open(file);
  const later = await alice.openDatabase(adapter);
  await later.create({ text: "after" });
  // Keep it outside the file: before others pull from this replica, and before closing.
  const bookmark = await later.bookmark();
  await sync(later, office);
  adapter.close();

  copyFileSync(`${file}.old`, file);
  adapter = SqliteAdapter.open(file);
  try {
    await alice.openDatabase(adapter, { bookmark });
  } catch (error) {
    if (!(error instanceof CromDBError) || error.code !== "REWIND_DETECTED") throw error;
    // An old file was put in its place. Go on with it, under a new instance ID.
    const old = await alice.openDatabase(adapter, { bookmark, adopt: true });
    await old.create({ text: "on the old file" });
  }

  // A replica in use gives a ticket, and its hello.
  const ticket = await office.registerReplica({ name: "Laptop" });
  const peer = await office.syncHello();

  // The old file joins with what it holds, and the next sync does the rest.
  const joined = await alice.openDatabase(adapter, { replicaOf: ticket, adopt: true, peer });
  await sync(joined, office);

  const texts = async (db: Database) => {
    const found: string[] = [];
    for await (const doc of await db.find()) {
      found.push(String(doc.content["text"]));
    }
    return found.sort().join(", ");
  };
  console.log(`office: ${await texts(office)}`);
  console.log(`laptop: ${await texts(joined)}`);

  adapter.close();
  officeAdapter.close();
  rmSync(folder, { recursive: true });
}
