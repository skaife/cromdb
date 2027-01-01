# CromDB

[![CI](https://github.com/skaife/cromdb/actions/workflows/ci.yml/badge.svg)](https://github.com/skaife/cromdb/actions/workflows/ci.yml)

An embeddable, replicated, offline-first document database with vector-clock conflict detection and document-level access control.

> **Status: 0.x, early but functional.**
>
> What works: documents with access control for the database and
> for each document, queries with paging, replicas that sync with
> each other, conflicts that are detected, kept, and resolved by
> people or apps rather than silently merged, purging deleted
> documents, with replicas that fell too far behind refused as stale,
> backups, retiring replicas, catching a replica restored from an old
> file, going on with it and joining it to the other replicas again,
> and recovering what only an old file had.
>
> Not yet: a network transport; editing the ACL or raising the level
> of a database that has replicas; and noticing every old file that was
> put back (see Backup and recovery, and Known issues).
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.
>
> Next: indexes, for sorting, categories, distinct values and
> "contains" in queries.

## CromDB Server

CromDB Server serves CromDB databases over HTTP, with logins through an OpenID Connect provider such as Keycloak and an admin UI in the browser. It is published as a Docker image, `ghcr.io/skaife/cromdb-server`.

The [Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md) covers setting it up with Docker Compose, the login provider, HTTPS, backups and upgrades. Servers sync with each other: two or more make one deployment, sharing the people and the databases, through the replication built into the CromDB engine (published on npm as `cromdb`), with conflicts detected and kept, and recovery. Web apps on other addresses of the same site can call it from the person's browser, once a server admin lists them. Like the rest of CromDB, the server is 0.x and not for production use. More in [the server's README](https://github.com/skaife/cromdb/blob/main/packages/server/README.md).

**To try it:** two servers and a login provider in one command, on your own machine, with a short walkthrough: [docker/try](https://github.com/skaife/cromdb/blob/main/docker/try/README.md). It is for trying only, with known passwords and plain HTTP, and never for real data.

## Web apps

Two npm packages are for web apps that use a CromDB Server from the person's browser. Like the rest of CromDB, they are 0.x, early but functional, and their API may change before 1.0.

- [`@cromdb/client`](https://github.com/skaife/cromdb/blob/main/packages/client/README.md): a typed client for the server's HTTP API, for any framework. `npm install @cromdb/client`
- [`@cromdb/vue`](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md): Vue 3 composables on the client, for the person signed in, lists of documents, editing with the case where someone else saved first, unsaved work kept in the tab, and conflicts; and components on them. `npm install @cromdb/vue vue`

An app on another address than the server needs Server 0.7.0 or later. Components (forms, fields, lists, tables and the conflict resolver) come with `@cromdb/vue` 0.2.0 and later, with [a family shopping list](https://github.com/skaife/cromdb/tree/main/examples/shopping-list) as the worked example. API tokens aren't there yet.

To start, [Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md) goes from a running server to a small notes app in Vue, step by step.

## Demo

The repository has a demo: three replicas of one database, each its own process with its own port and file, syncing over HTTP through small servers built on the public API, with a page to drive them.

Three replicas, each its own process: a note travels A to B to C and back, with no conflict.

![Scene 1: a note is created on A, synced to B and edited, synced to C and edited, then synced back to A and B.](https://raw.githubusercontent.com/skaife/cromdb/main/demo/media/scene-1.gif)

Two replicas edit the same note offline. All three detect the same conflict and agree on it without a coordinator, and resolving it on one replica settles it everywhere.

![Scene 2: B and C edit the same note offline, all three replicas show the same conflict, and resolving it on A settles it on all three.](https://raw.githubusercontent.com/skaife/cromdb/main/demo/media/scene-2.gif)

To run it from a clone:

```
npm install
npm run demo
```

Then open http://localhost:4000. It runs on this machine only, with no login. See [demo/README.md](demo/README.md).

## What it is

CromDB is a database you embed in your application, not a separate server. It stores schemaless JSON documents, using SQLite underneath.

A database can be in several places at once. In each it is a replica, which can be edited on its own, including while offline. Replicas then sync with each other. When two replicas edit the same document, both versions are kept until someone decides between them.

Documents can have a parent through a `parentId` field. Stored documents are never rewritten to fit a new schema, so older documents stay exactly as they were written.

## Install

```
npm install cromdb
```

Requires Node 24.13.1 or newer, and is tested on Linux, Windows and macOS with Node 24. CromDB uses better-sqlite3, a native module. Prebuilt binaries cover Linux, macOS and Windows on x64 and arm64, so no build tools are needed there. On other platforms, installing needs a C++ build toolchain, Python, and `npm install-scripts approve better-sqlite3`, because npm blocks dependency install scripts by default.

## Quick start

In a folder of its own:

```sh
mkdir notes
cd notes
npm init -y
npm install cromdb
```

Put the three blocks of code below, one after the other, in a file called `notes.mts`, and run it with `node notes.mts`. Node runs TypeScript as it is, and `.mts` tells it the file is a module. The database is the file `notes.db` in the same folder: it stays there, so each run adds two more documents.

Open a database file and a session. A session identifies its user by ID, such as the account ID your sign-in system gives. A new database admits only the session that created it, as its admin; the admin decides who else may read, edit and create documents.

```ts
import { Session, SqliteAdapter } from "cromdb";

// Open (or create) a database file. A session identifies its user by
// ID, such as an account ID from your sign-in system. A new database
// admits only the session that created it, as its admin.
const adapter = SqliteAdapter.open("notes.db");
const alice = Session.withId("alice");
const db = await alice.openDatabase(adapter);

// Let every signed-in user in, to create, read and edit documents.
// Each document's own readers and writers still decide who may read
// and edit it.
const acl = await db.getAcl();
acl.creators = ["*"];
acl.readers = ["*"];
acl.writers = ["*"];
await acl.save();
```

Create, read, edit and find documents:

```ts
// Create a document. readers and writers default to ["*"].
const note = await db.create({ title: "Groceries", items: ["milk"], done: false });
console.log(`alice created ${note.id}`);

// Read it back, edit it in place, and save.
const loaded = await db.get<{ title: string; items: string[]; done: boolean }>(note.id);
if (loaded === undefined) {
  throw new Error("note not found");
}
loaded.content.items.push("eggs");
await loaded.save();
console.log(`items now: ${loaded.content.items.join(", ")}`);

// Another user, on the same database file.
const bob = await Session.withId("bob").openDatabase(adapter);
await bob.create({ title: "Bob's list", items: [], done: false }, { readers: ["bob"], writers: ["bob"] });

// find returns only what the session can read.
const open = await db.find({ where: { done: false } });
console.log(`alice sees ${open.count} open note(s)`);
for await (const doc of await bob.find({ where: { done: false } })) {
  console.log(`bob sees: ${String(doc.content["title"])}`);
}
```

Read a large result in pages:

```ts
// Read a large result in pages: each page has at most limit documents,
// and its next is the after for the following page. next is undefined
// after the last page.
let after: string | undefined;
let pages = 0;
do {
  const page = await bob.find({}, { limit: 100, after });
  pages++;
  console.log(`page ${pages}: ${page.count} document(s)`);
  after = page.next;
} while (after !== undefined);
```

The first run prints, with an ID of its own:

```
alice created 5f0c2f5e-3c53-4a0e-9d3b-6a1f0f5d7c21
items now: milk, eggs
alice sees 1 open note(s)
bob sees: Groceries
bob sees: Bob's list
page 1: 2 document(s)
```

Pages are positions in the order (`createdAt`, then `id`), not a snapshot: each page is read when it is asked for. A document present for the whole pass is seen exactly once, one created during the pass shows up on a later page, and one deleted doesn't. A document that arrives by sync with an earlier `createdAt` than the pass has reached is missed by that pass. A page can hold fewer than `limit` documents and still have a `next`; only an undefined `next` means the end. The cursor works on any replica and after a restart, with the same filter.

## Replication

Make a second replica, edit both, and sync. This is a program of its own, with both replicas in memory: put it in `sync.mts` beside `notes.mts`, and run it with `node sync.mts`.

```ts
import { Session, SqliteAdapter, sync } from "cromdb";

const alice = Session.withId("alice");

// The first replica, and an empty adapter for the second.
const adapterA = SqliteAdapter.open(":memory:");
const adapterB = SqliteAdapter.open(":memory:");
const a = await alice.openDatabase(adapterA);

// createReplica copies the database into the empty adapter (admin only).
await a.createReplica(adapterB);
const b = await alice.openDatabase(adapterB);
console.log(`replica ${b.instanceId} of database ${b.databaseId}`);

// Each replica can be edited on its own, including while offline.
await a.create({ city: "Lisbon" });
await b.create({ city: "Osaka" });

// sync pulls each way. Both sessions must be admins.
await sync(a, b);
```

When both replicas edit the same document before syncing, the result is a conflict. Here `task` is a document created on `a` and already synced to `b`:

```ts
// Both replicas edit the same document before syncing.
const onA = await a.get<Task>(task.id);
const onB = await b.get<Task>(task.id);
if (onA === undefined || onB === undefined) {
  throw new Error("task not found");
}
onA.content.status = "done";
await onA.save();
onB.content.status = "blocked";
await onB.save();
await sync(a, b);

// Neither edit is lost. Every replica shows the same version as the
// document (the primary) and keeps the other as a conflict version.
const inConflict = await a.find({ inConflict: true });
console.log(`documents in conflict: ${inConflict.count}`);
const current = await a.get<Task>(task.id);
const conflict = await current?.conflict();
if (current === undefined || conflict === undefined) {
  throw new Error("expected a conflict");
}
for (const version of conflict.versions) {
  console.log(`${version.isPrimary ? "primary " : "conflict"}: ${version.document.content.status}`);
}
```

Resolve it:

```ts
// Editing a document in conflict works, and says the conflict remains.
current.content.title = "Ship 0.1.0 (reviewed)";
const { editedThroughConflict } = await current.save();
console.log(`edited through conflict: ${editedThroughConflict}`);

// A person or the app decides. Here, keep "done" with the new title.
const fresh = await (await a.get<Task>(task.id))?.conflict();
await fresh?.resolveWithContent({ content: { title: "Ship 0.1.0 (reviewed)", status: "done" } });
await sync(a, b);
```

The full programs are in [packages/engine/examples/](packages/engine/examples/). `npm test` runs them.

## Concepts

### Replicas and sync

These words are used throughout:

- **Database**: the documents themselves, with one database ID, wherever they are.
- **Replica**: that same database in one location, with its own storage and its own instance ID.
- **Swarm**: all the replicas of one database. (It has nothing to do with Docker Swarm.)
- **Copy**: a different database, with a database ID of its own, which may or may not look the same. A replica is never called a copy.

Each replica has its own storage. An admin makes a new replica with `createReplica` when both are in one process, or with a ticket when the new replica is on another machine (see below). Replicas are edited independently and exchange changes with `pullFrom` (one way) or `sync` (both ways), as often or as rarely as suits the app.

Changes travel as batches of plain JSON (`exportChanges` and `applyChanges`), so they can be carried over any transport. CromDB doesn't include a network transport yet, but an app can carry the batches itself. The receiver asks `syncPosition` how far it has got with the source, the source exports the changes after that, and the receiver applies them, repeating while the result's `hasMore` is true:

```ts
// The receiver says how far it has got.
const since = await target.syncPosition(source.instanceId);
const request = JSON.parse(send(JSON.stringify({ since }))) as { since: number };

// The source answers with the changes after that.
const batch = await source.exportChanges({ since: request.since });
const response: unknown = JSON.parse(send(JSON.stringify(batch)));

// The receiver applies them, and stores its new position.
const result = await target.applyChanges(response);
```

Here `send` stands in for the network. The full loop is in [packages/engine/examples/custom-transport.ts](packages/engine/examples/custom-transport.ts). `pullFrom` and `sync` do the same for two databases open in the same process.

Before the batches, the two replicas can check each other with a handshake, so a mismatch (another database, or a replica that needs upgrading) fails with one clear error before anything moves:

```ts
// a sends its hello; b checks it and answers with its own.
const helloA = JSON.parse(send(JSON.stringify(await a.syncHello()))) as SyncHello;
await b.checkPeer(helloA);
const helloB = JSON.parse(send(JSON.stringify(await b.syncHello()))) as SyncHello;

// a checks b's answer. Both now know the level they sync at.
const { level } = await a.checkPeer(helloB);
```

The replica that applies batches is the one that needs the check. For a peer on CromDB 0.2.0 or earlier, which has no handshake, call `checkPeer(undefined)`; such a peer can only sync a level-1 database (see Levels). `pullFrom` and `sync` do the handshake themselves.

A replica can have a name, a display label given to `createReplica(target, { name })` or `registerReplica({ name })`, or to `openDatabase(adapter, { replicaName })` for a new database's first replica. Names travel with sync and needn't be unique. `db.replicas()` lists every replica this one knows about, with its instance ID, name and creation time, its `status` (`"active"`, or `"retired"`; see Retiring) and `introducedBy`, the replica that introduced it (undefined for the database's first replica). Once any replica is named, every replica must run CromDB 0.2.0 or later, since 0.1.x refuses batches carrying a replica's name.

A replica accepts changes only from replicas it knows about. A new replica can always sync with the one it was copied from, and it can sync with the others once they have learned of it, through sync with a replica that already knows it.

To make a replica on another machine, an admin calls `registerReplica` on an existing replica. It registers the new replica and returns a ticket, plain JSON holding the database's system documents. On the other machine, `openDatabase` with `replicaOf` makes an empty adapter that replica, and its first sync, with the replica that wrote the ticket, brings every document:

```ts
// a registers the new replica and sends its ticket. The other side makes
// the replica from it, in an empty adapter of its own.
const ticket = JSON.parse(send(JSON.stringify(await a.registerReplica()))) as ReplicaTicket;
const b = await alice.openDatabase(adapterB, { replicaOf: ticket });
```

The session opening the ticket must be an admin, since the sync that fills the replica needs one. Until that first sync has finished, the new replica is behind, like any replica that hasn't synced: opened is not the same as caught up. A ticket is single-use, so treat it like a database file: opening one ticket twice, on two adapters, makes two replicas with one identity, which sync can't always detect. A ticket that is never used leaves its registration behind, as a replica that never syncs.

### Access

The database has an ACL, a list of users for each access type:

- `readers` may read documents, and `writers` may edit them.
- `creators` may create documents.
- `admins` may change the ACL, make replicas, and sync. Being an admin doesn't let you read or edit documents; that takes `readers` or `writers`.
- `noAccess` overrides every other list: someone in it can't even open the database.

The lists are independent. Editing a document also needs reading it, so someone in `writers` but not `readers` can edit nothing. Someone in `creators` but not `readers` can create documents but not read them back, like a drop box. Anyone in any list but `noAccess` may open the database. A new database lists only the session that created it, so nobody else can open it until an admin adds them. `noAccess` holds user IDs only. An admin can't put themselves in it, at least one admin must stay outside it, and an admin may lock out another admin. `ACCESS_TYPES` lists the access types.

Each document also has its own readers and writers, which can only narrow what the ACL allows. An entry in any list is a user ID, `"*"`, or `"anonymous"`: an ID admits that user, `"*"` admits every signed-in user, and `"anonymous"` admits everyone, including sessions with no user. So the ladder is an ID, then `"*"`, then `"anonymous"`. A document's readers and writers default to `["*"]`, which then means every signed-in user the ACL lets read or edit, never anyone else.

A user ID is 1 to 512 characters from U+0021 to U+007E (ASCII letters, digits and punctuation, no spaces), such as an account ID or an email address. IDs are stored as given and compared exactly, so `"Alice"` and `"alice"` are two users. `"*"`, anything starting with `"["`, and `"system"` and `"anonymous"` in any case are reserved. Show people's names from your own user records; CromDB stores only IDs.

Access is checked on every call, not only when the database is opened, so a change to the ACL takes effect at once, even for a `Database`, `Document` or `Acl` loaded before it. `db.myAccess()` and `doc.myAccess()` say what the session may do, for showing the right buttons; the checks still run.

Every write records who made it. A version whose writer wasn't in its own writers list is treated as unauthorized: it is held as a conflict until a writer confirms it, rather than trusted.

Sync is not limited by the readers lists: a batch holds every document, so an admin who syncs, or who makes a replica, gets every document, even ones the ACL doesn't let them read. Give admin only to people and services you'd trust with all of it.

One adapter can be open in several sessions at once, one `Database` per user, which is how a server serves many users from one file. Each sees the others' writes, ACL changes, conflicts and synced changes as soon as they are made, and each checks its own user's access.

### Levels

Each database has a level, a version of what replicas store and exchange: `db.level`, and `SUPPORTED_LEVELS` for the levels an engine can handle (1 to 4 in this release). Every database this release creates is at level 4, which identifies users by ID, has the ACL described under Access, and can purge (see Purge and stale replicas). `db.replicas()` shows the highest level each replica supports, as far as this replica knows.

A database made by CromDB 0.6.0 is at level 3: level 4 without purge or settings. It keeps working as before, and syncs with replicas on 0.6.0. While it has no other replica, an admin can raise it to level 4 with `db.raiseLevel()`; raising a database that has replicas is not available yet. Document and ACL versions change with the level, so versions read before a raise don't match afterwards.

A database made by CromDB 0.4.0 or 0.5.0 is at level 2. It also identifies users by ID, but its ACL has only creators and admins: everyone may open it, and each document's own lists decide who reads and edits it. It keeps working as before, and syncs with replicas on 0.4.0 and 0.5.0. Its ACL shows readers and writers as `["anonymous"]` and noAccess as `[]`, and they can't be changed there. There is no way yet to move a level-2 database to level 3.

A database made by CromDB 0.3.0 or earlier is at level 1, which identifies users by name: names compare without regard to case. It keeps working as before. Open it with `Session.named(name)`, not `Session.withId`, and it syncs with replicas on 0.2.0 and 0.3.0 as it did. There is no way yet to move a level-1 database to IDs.

Replicas sync only at the same level. CromDB 0.3.0 and earlier can't open or sync a level-2 database, 0.5.0 and earlier can't open or sync a level-3 one, and 0.6.0 and earlier can't open or sync a level-4 one: they refuse it with `UPGRADE_REQUIRED`.

### Purge and stale replicas

Deleting a document leaves a tombstone, so the deletion reaches every replica. In a level-4 database (see Levels), `db.purge()` removes the tombstones this replica recorded more than `purgeAfterDays` ago, except those in a conflict, and drops change entries that a later entry for the same document makes unnecessary. It is admin only and runs only when called; the engine has no timers. `purgeAfterDays` is a database setting, 90 by default and 1 to 3650: `db.getSettings()` reads it, and an admin changes it with `db.saveSettings({ purgeAfterDays })`. Settings replicate. If two admins change them on two replicas before those sync, every replica ends with the larger value, even when one admin had lowered a value the other's change still has. Saving the settings again, on any replica, sets the value on all of them. Engine 0.8.1 and earlier could leave replicas holding different values after such changes; saving again fixes that, and from engine 0.8.2 each replica also settles it the first time 0.8.2 or later opens it.

A replica that kept an old version of a purged document must not hand it back. So replicas tell each other, with each hello and batch, how far they hold each other's changes and how far each has purged. A pull is refused with `STALE_REPLICA` when the replica pulling can't show it holds everything below the purge horizon of the replica it pulls from, which that replica can no longer send, or when the replica it pulls from can't show the same for the puller's own purges. The check doesn't prove a deletion is missing. It proves only that it can't be shown present. Deletions above a horizon haven't been purged and sync as usual. So a refusal may turn out unnecessary, but a pull it lets through can't bring back a purged document. A replica that keeps pulling, directly or through other replicas, within `purgeAfterDays` is never refused.

A replica refused because it is behind is stale: `db.syncState()` says so. It can still be read, but it takes no writes (`READ_ONLY`) until a pull from a replica that hasn't purged that far brings it up to date. Otherwise, make a new replica from a ticket in its place, and recover what only the stale one had (see Backup and recovery). `db.replicas()` shows `knownThrough` for each other replica: how far this replica holds that one's changes.

Purge frees space inside the storage. `SqliteAdapter` gives it back to the file system with `adapter.compact()`, which rewrites the file and can take a while on a large database.

### Backup and recovery

These work on level-4 databases.

**Backups.** `db.backup(target)` copies the replica into an empty storage adapter: every stored document, and the replica's own state. A backup can be opened and read, but it takes no writes (`READ_ONLY`) and doesn't sync (`SYNC_MISMATCH`), so it can never write under the replica's identity. `db.syncState()` shows `backupOf`. A backup file can't be opened by CromDB 0.7.0 or earlier. There are two ways to use one:

- If it is all that is left of the database, adopt it: `session.openDatabase(adapter, { adopt: true })` gives it a new instance ID, retires the replica it is a backup of, and makes it writable. Replicas still in use don't know the adopted one and refuse it, so adopt only when no other replica is in use.
- Otherwise, make a new replica from a ticket, and recover from the backup (below).

**Replicas that went back.** A replica restored from an old file, a virtual machine snapshot, or a duplicate of its file has a change log that went back, and its later writes would reuse what other replicas already have. Replicas tell each other, in each hello, how far they know each other's change logs and the last few entries they saw, so a replica that went back is caught at its next sync with one that saw more of it: it refuses with `REWIND_DETECTED`, and from then on the replica takes no writes and doesn't sync. `db.syncState()` shows `rewound`. The other replicas refuse it with `REWIND_DETECTED` too. Bookmarks (below) notice it earlier, before it writes anything. Replace a replica that was caught only by a sync: make a new replica from a ticket, recover from the old file, and retire its instance ID.

**Bookmarks.** Nothing inside an old file shows that it is old, so keep a bookmark outside it. `db.bookmark()` says where the replica's change log is, as plain JSON. Make one before other replicas pull from this one and one before closing, and keep the latest somewhere that isn't put back together with the file. Give it to the next opening: if an old file was put in the replica's place, that refuses with `REWIND_DETECTED` and writes nothing.

```ts
try {
  await alice.openDatabase(adapter, { bookmark });
} catch (error) {
  if (!(error instanceof CromDBError) || error.code !== "REWIND_DETECTED") throw error;
  // An old file was put in its place. Go on with it, under a new instance ID.
  const old = await alice.openDatabase(adapter, { bookmark, adopt: true });
  await old.create({ text: "on the old file" });
}
```

With `adopt: true`, as above, the file keeps its content and takes writes at once, and its new changes can't be mistaken for those that were lost. Without a bookmark nothing is checked, and only a later sync may show it. After replacing the storage on purpose (a restore, an adopted backup, a new replica), open it once without the old bookmark. `inspectDatabase(adapter, bookmark)` makes the same check without opening the database.

**Joining again.** The other replicas refuse a file that went on this way until it joins them:

```ts
// A replica in use gives a ticket, and its hello.
const ticket = await office.registerReplica({ name: "Laptop" });
const peer = await office.syncHello();

// The old file joins with what it holds, and the next sync does the rest.
const joined = await alice.openDatabase(adapter, { replicaOf: ticket, adopt: true, peer });
await sync(joined, office);
```

An old file that is put back rejoins the swarm as a new replica. What only it held goes out, what it lacked comes in, and documents changed on both sides become ordinary conflicts. The access lists are the other replicas'; `db.accessDifferences()` shows how its own differed. A file that was away longer than deletions are kept is refused with `STALE_REPLICA`, and one written to after it went back, before that was noticed, with `REWIND_DETECTED`. Nothing is written then: make a new replica from the ticket, which is still unused, and recover from the file. A file last used by engine 0.8.2 or earlier may count as too old sooner, because it lacks a record this needs. Joining is for a file that takes its replica's place, not for a duplicate of a file still in use: the identities it had are retired everywhere.

The whole program is in [packages/engine/examples/old-file.ts](packages/engine/examples/old-file.ts).

**One clock, two contents.** When a sync brings a version with the same vector clock as the one here but other content, which happens after an old file was written to unnoticed, each replica keeps its own and lists the other among `db.suspects()`, with `sameClock` true. Accepting or discarding it on one replica settles it on all of them.

**What a bookmark can't show.** A whole machine put back, with the bookmark on it; a machine resumed from a snapshot with its memory; and one file or ticket used twice, by two replicas at once. See [Known issues](#known-issues).

**Retiring.** `db.retireReplica(instanceId)`, admin only, retires another replica for good: every replica that learns of it, through sync, refuses that replica, and the replica itself, once it pulls its own retirement, takes no writes and doesn't sync. If two admins write the same registration at once, retired wins. `db.replicas()` shows a retired replica's `status` as `"retired"`, once the retirement has reached that replica. Retire a replica only once the replicas it introduced have synced with others, since until then only it can vouch for them.

**Recovering.** On a new replica, `db.recover(oldAdapter)`, admin only, compares every document version on an old file (one that went back, got stuck stale, was retired, or a backup) with what this replica holds, and keeps each version only the old file had as a suspect, on this replica only: suspects never replicate. Nothing is written to any document, and the old file is only read. `db.suspects()` lists them, each with a reason:

- `"absent"`: the document isn't on this replica. It may never have got here, or it may have been deleted and purged, so accepting it can bring back a document someone deleted.
- `"concurrent"`: the document is here, and this version isn't superseded by what is here. From 0.8.2 this includes a version with the vector clock of one here but other content, as a replica that went back and was then written to holds; before, it was counted as known and not shown.
- `"deleted"`: the old file deleted the document, which is live here.

A person decides each one. `suspect.accept({ ifVersion: suspect.current })` writes it as a new version that supersedes everything this replica holds of the document, with the access that write would need, and it syncs like any other write. `acceptWithContent` writes content the person merged instead. `discard()` drops it. `db.suspect(key)` finds one pending suspect by its `key`, or returns undefined once it has been decided. Recovering again from the same file offers only versions it hasn't compared before, so a discarded suspect never comes back. If you recovered from a replica that went back with an engine before 0.8.2, recover from it again. One case still can't be seen: a document the copy changed fewer times after it went back than the replica it was copied from had. Its version counts as known. Changes to the ACL, settings and replicas made only on the old file aren't recovered.

**Storage space.** `adapter.spaceUsage()` returns `{ totalBytes, freeBytes }`, so an app can compact only when enough is free.

### Versions

`save` refuses with `STALE_DOCUMENT` if the document has changed since it was loaded. A caller that keeps nothing between requests, such as an HTTP API using `If-Match`, gets the same check through `doc.version`: an opaque string, the same on every replica for the same version of a document. Hand it to the client, and when the edit comes back, load the document with `db.get(id, { ifVersion })`, which refuses with `STALE_DOCUMENT` if it has changed since, then edit and save it. `conflict.version` and `doc.conflict({ ifVersion })` do the same for a conflict's set of versions, and `acl.version` and `db.getAcl({ ifVersion })` for the database ACL.

### Conflicts

Each document carries a vector clock, so replicas can tell an edit that follows another from two edits made independently. Independent edits are never silently merged or dropped. The one exception is a replica's file that was put back, or used twice, without being noticed: see [Known issues](#known-issues). Every replica picks the same version as the primary, the one `get` and `find` return, and keeps the others as conflict versions.

A person or the app resolves the conflict: `conflict()` lists the versions, and `resolveWith`, `resolveWithContent` or `resolveByDeleting` writes one version that replaces them. `find({ inConflict: true })` lists documents waiting for a decision. Saving a document that is still in conflict works, and its result has `editedThroughConflict: true`, so the app can prompt the user to resolve it. A resolve call reports the same way: it is true when versions the user can't read are left in conflict.

### Storage

`SqliteAdapter.open(file)` opens or creates a database file, and `":memory:"` opens one that lives only in memory. With `SqliteAdapter.open(file, { exclusive: true })`, the adapter takes the file's lock at open and keeps it until `close`, so no other connection or process can open the file meanwhile: they get `STORAGE_LOCKED`. Use it when one process owns the file, as a server does. The lock is SQLite's own, so the operating system releases it if the process dies, and no lock file is left behind. SQLite's locks aren't reliable on network file systems, so keep database files on a local disk.

A write returns once it is on the disk, so a power cut can't take it back (0.8.2 and later; SQLite's `synchronous = FULL`, and `fullfsync` on macOS). That costs one disk sync for each write: well under a millisecond on a good SSD, and tens of milliseconds on a slow disk, an SD card or some Windows machines, where 1,000 separate writes can take 20 to 30 seconds. A sync, a purge or a backup is a few commits however many documents it covers, so it costs about the same as before. It relies on the disk being honest: some drives and virtual machines say data is written while it is still in a cache. A storage adapter of your own should make the same promise when its outermost `transaction` returns.

### Errors

CromDB's own failures throw `CromDBError`, whose `code` says what went wrong, such as `ACCESS_DENIED` or `STALE_DOCUMENT`; `CromDBErrorCode` lists them all. A minor release can add codes, so code that handles errors should keep a fallback, such as a `default` case that passes on `e.code`. A `Record<CromDBErrorCode, ...>` or an exhaustive `switch` has no fallback: it stops compiling when a code is added, which is what you want only if you want to hear about every new code.

## Known issues

- **An old file nobody noticed.** A replica whose file went back (an old
  file, volume or snapshot put back in place, or one ticket or file used by
  two replicas) can write versions with vector clocks other replicas already
  hold for other versions. With a bookmark (see
  [Backup and recovery](#backup-and-recovery)) this is noticed at the next
  opening, before anything is written, and every version is kept. Without
  one, or in the cases a bookmark can't show, a document changed on both
  sides ends up like this:
  - Changed as many times after the file went back as it had been in what
    was lost: the clocks are equal, both versions are kept, and a person
    chooses (`sameClock`, above).
  - Changed fewer times: the clock is lower, so the version counts as an
    earlier one. A sync drops the old file's version, and `db.recover`
    counts it as known.
  - Changed more times: the clock is higher, so the old file's version
    replaces the one the other replicas hold, with no conflict.

  In the last two cases nothing is reported: an edit is gone, and nobody is
  told. If three different versions have one clock, the third may not be
  shown. In a database below level 4, each replica keeps its own version in
  the first case, and nothing is reported there either. CromDB's own backup,
  adopt and recover aren't affected.

  The case to watch for is a whole machine put back and then used offline:
  the bookmark went back with the file, and no sync has shown yet that the
  file is old. After putting back a whole machine, let it sync before anyone
  saves on it. A sync with a replica that saw more of its log refuses with
  `REWIND_DETECTED`, and then nothing is lost without a word.
- **A suspect accepted late.** If a suspect from recovering is left
  undecided for longer than the database's purge time, and meanwhile the
  document is deleted and purged, accepting the suspect can bring the
  document back on that replica only. Decide suspects promptly, or
  discard old ones.

## Limitations

- A stale replica can't be brought back by itself: pull into it from a replica that hasn't purged as far, or replace it with a new replica and recover from it.
- An old file put back is noticed only with a bookmark kept outside it, or at a later sync with a replica that saw more of its log. Changes written before it is noticed can be dropped, or replace others, without a conflict being shown (see Known issues).
- A replica only one retired replica knows about can't be accepted by the others: introduce it again from a replica they know.
- Backup and recover read the whole database into memory, as sync and purge do.
- No network transport (see Replicas and sync).
- Editing the database ACL on two replicas before they sync isn't supported yet: the sync stops with an error.
- Queries are simple: by parent, top-level or orphaned, conflict status, and equality on top-level fields.
- The API may change before 1.0.

Until the items above exist, don't rely on CromDB for data you can't afford to lose.

## API

Everything public is exported from `packages/engine/src/index.ts`, and the doc comments ship in the package's type declarations, so editors show them.

## Development

```
git clone https://github.com/skaife/cromdb.git
cd cromdb
npm install
npm run build
npm test
npm run typecheck
```

Build before the tests: the packages use each other's builds.

## License

MIT, see [LICENSE](LICENSE).
