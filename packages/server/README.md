# @cromdb/server

> **Status: 0.x, private.** This package isn't published. It is the start of
> CromDB Server. It can be set up and started, people can log in through an
> OpenID Connect provider, server admins can invite and manage people and
> make databases, and people can use the databases they have access to,
> all through the API or the admin UI it serves at `/`. Servers can join a
> deployment, sync its directory of people, and hold replicas of the same
> databases, synced with each other. Not for production use. Its shapes
> may change before 1.0.

CromDB Server serves CromDB databases to people over HTTP, with logins
through an OpenID Connect provider such as Keycloak. It reaches every
database, including its own, through a CromDB [driver](../driver/README.md)
([level 4](../driver-level-4/README.md)), never through the engine or SQLite
directly.

To run it, see [the Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md).
Web apps call it through
[@cromdb/client](https://github.com/skaife/cromdb/blob/main/packages/client/README.md)
or [@cromdb/vue](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md).

## What works

- `cromdb-server setup` makes a new data directory: it asks each question,
  or takes each answer from a flag so it can run without a terminal. It
  checks the login provider's discovery document and keys, and the
  certificate and key files if the server serves HTTPS itself. If anything
  fails, it removes what it made.
- `cromdb-server start` serves over HTTP or HTTPS. Renewed certificate files
  (from certbot, say) are loaded without a restart, once both files make a
  usable pair again. It keeps an idle connection open 65 seconds, longer
  than a proxy's usual 60 (see Docker below).
- `cromdb-server setup --join URL` sets a server up to join the deployment
  of the server at URL instead of starting a new one, and `CROMDB_JOIN` does
  the same for the Docker image. The joining server shows a waiting screen
  until a server admin of the other approves it (see Servers that sync).
- `cromdb-server run` is what the Docker image runs: on an empty data
  directory it sets up from `CROMDB_*` variables first, never asking, then
  starts. `cromdb-server health` asks the server on this machine whether it
  is up, for the image's health check.
- A Docker image of one server (see Docker below).
- Login through the OpenID Connect provider (see Login below), sessions, and
  logout.
- Web apps served from other addresses of the same site can call the API
  with the person's session, once a server admin lists them (see Apps on
  other addresses below).
- The API under `/api/v0` for the person logged in, people, invitations,
  databases, their access lists, documents and conflicts (see The API
  below), described by `GET /api/v0/openapi.json`.
- The admin UI (the `@cromdb/admin-ui` package), served at `/`:
  a sign-in screen, the menu, the Databases list with New database and each
  database's replica and conflict counts, and a database's tabs. Documents:
  the documents in pages with a filter and extra columns, and an inspector
  beside them to read, edit, make and delete documents, and to resolve a
  document's conflict (keep one version, save new content, or delete it).
  Access (for the database's admins): who may do what, as a grid of the
  five lists. Replicas: the replicas this server's replica knows of, active or
  retired, which server holds each, and Retire for the database's admins
  (only for a replica no server of the deployment holds). Backups (for the
  database's admins): its backups in the backup sets and the files restores
  replaced, Recover from each, and the suspects recovering found, to accept
  (as they are or with edits) or discard. Settings: the name, how long
  deletions are kept, and the file's size and free space. A database whose
  replica here takes no changes (stale, a backup put in place, rewound or
  retired) is badged in the list and has a banner on every tab saying why
  and what to do. For server admins, People:
  everyone on the server, filtered by name, email and status, with a
  person's details beside the list, where they can be made or stopped
  being a server admin and disabled or enabled; and Invitations: invite
  someone by email, and the invitations not yet used, with Revoke; Settings:
  every setting but the client secret, which can only be replaced, with
  each one that waits for a restart marked, and Restart now when something
  starts the server again (see Settings while it runs); Backups: the sets
  in the backups folder, the last backup, its free space, and Back up now;
  Status: the versions, whether a newer version is published (when the
  update check is on), the databases the server couldn't open, the last
  backup, the free space where the data and the backups are, and what the
  last maintenance did to each database; and Servers: join requests to
  approve or refuse after comparing key fingerprints, every server of the
  deployment with how this one syncs with it (when the next try is, after
  failures, and the days left before a shared replica may go stale), Sync now,
  links, Remove, the directory's home, and what waits for a first sync
  since the server started (see Servers that sync). An old database file
  that was put back is shown on Status and on the database's page, with one
  button to bring it up to date (see An old file put back). A server waiting to join
  shows a waiting screen instead, with both servers' fingerprints. Leaving
  a screen with unsaved changes asks first. See The admin UI below.
- `cromdb-server config list | get KEY | set KEY VALUE` reads and changes the
  settings. Secrets are never shown or taken on the command line.
- `cromdb-server admin grant EMAIL` makes someone a server admin, inviting
  them if they are unknown. It is the way back in when no server admin can
  log in.
- `cromdb-server version` shows the versions of the server, driver and engine.
- Backups of a running server, nightly and with Back up now, and
  `cromdb-server backup` for a stopped one; restoring one database while
  the server runs, and a whole server with `cromdb-server restore`; and
  recovering what only an old file of a database has (see Backups).
- Noticing at a start that an old file of a database was put back, going on
  with it, and bringing it up to date from another server with what was
  saved in it (see An old file put back).
- Retiring a replica of a database, for good (see The API).
- One program at a time per data directory: the server and every command
  lock its database files while they run (see The data directory).
- A daily maintenance: a backup, then a purge of every database the server
  holds, and compaction of a file with enough free space (see
  Maintenance).
- An update check, off unless turned on, that says on the Status page when
  a newer version is published (see Updates).
- Servers of one deployment sync its directory: the people, their
  invitations, logins and server admin role, and the servers and links
  themselves (see Servers that sync).

## Not yet

Putting a whole server that syncs back from
a backup set (it is set up anew to join instead: see Restoring when
servers sync); an image for arm64
(the Docker image is linux/amd64 only); and rate limiting of the people's
routes (put a reverse proxy in front if you need it).

## Servers that sync

These words are used throughout, here and in the admin UI:

- **Database**: the documents themselves, with one database ID, wherever they are.
- **Replica**: that same database in one location, here a server. A replica is never called a copy.
- **Swarm**: all the replicas of one database. (It has nothing to do with Docker Swarm.)
- **Copy**: a different database, which may or may not look the same.
- **Deployment**: the servers that work together.

A deployment is one or more servers that share a directory of people:
someone invited on one server can log in on every server, with the same
login, and a server admin is one everywhere. Each server holds a replica
of the directory and syncs it with the others, and holds the databases it
was given a replica of (see Databases on several servers).

Each server has a key pair (Ed25519), made by setup (or at its first start
if it was set up before servers synced). Its fingerprint, eight groups of
four hex digits, is in setup's output, the start log, and the Servers page.

**Joining.** A new server is set up with `cromdb-server setup --join URL`,
URL being any server of the deployment (`CROMDB_JOIN` in Docker). Setup
learns the deployment's login provider from that server, so it asks no
issuer and no first admin, and prints both fingerprints. When it starts,
the new server asks to join, signed with its key, and until it is approved
it shows only a waiting screen (no logins), with its own fingerprint and
the other server's. On that server, the Servers page lists the request; a
server admin compares the fingerprints with the waiting screen (or the new
server's log), and approves or refuses it. Once approved, the new server
makes its replica of the directory, syncs it, and opens for logins.

- A request nobody decides expires after 24 hours; the waiting server then
  asks again. At most 20 wait at once (a new one makes the oldest expire),
  and one address may ask 10 times a minute.
- A refused server stops asking and says so. `cromdb-server join-again`
  (with the server stopped) asks again, or asks another server with
  `--join URL`.
- A request is refused when it uses another login provider, when the
  server is in the deployment already or was removed from it, or when the
  directory's database level is one the new server's driver doesn't serve.
  Servers of different versions sync while their levels match; the Servers
  page notes a different version.

**Links.** Servers sync over links. A link is run by one server, which
makes every call (a pull, then a push) to the other, so only the other has
to be reachable: a server behind NAT runs its links. The join makes the
first link, from the new server to the one that approved it. Link (on the
Servers page of the server that will run it) adds another; until then two
servers sync only through others. Each link has its own token: the running
server asks for it with a request signed by its key, the other keeps only
its hash. The token is replaced after 30 days, the old one working 10
minutes more. Revoke link, on the other server, refuses its next call
(`PEER_REVOKED`) until a server admin there links again. Each server syncs
every `syncIntervalSeconds` (60 by default, 10 to 3600, live) with each
server it runs a link to, and Sync now runs a round at once.

The routes other servers call are under `/api/v0/peer/`. They take no
cookies and need no Origin; bodies may be up to 32 MB there (1 MB
elsewhere). Failed token checks are limited to 10 a minute per address.
Over plain `http://` off the machine, the token and the data cross the
network unencrypted: the Servers page marks such a link "Not encrypted".

**The directory's home.** One server, the home (the one that started the
deployment, at first), does the directory's housekeeping after each sync:
it resolves the directory's conflicts, and merges two invitations of one
email made on two servers before either saw the other's (the older stays,
and until then logging in uses the older). The others merge as they read.
A server admin on the home can move it to another server (Make directory
home); the home stops at once, and the other takes over when the change
reaches it.

**Databases on several servers.** The directory keeps a catalog of every
database of the deployment: its name, its home, and the servers that hold
it. A database is made on one server, its first home. Add to server (on its
Replicas tab, server admins, on a server that holds it) gives another server
a replica: the holder makes a ticket for it, sent at once when the holder runs a
link to that server, or kept until that server's next round over its link to
the holder. When neither runs a link to the other, the page offers to link
them first. Add to this server, on the Databases page's Elsewhere rows, asks a
holder this server runs a link to. Each round syncs the directory, then every
database both servers hold; a database the other side refuses is shown on
the Servers page, and the others go on. Remove from a server (on another
holder) retires that server's replica; it takes the database off when it
learns, keeping the file in `databases/removed` for 30 days. A database is
never removed from its home (move the home first), and a replica another
server of the deployment holds is removed from that server, never retired
outright (`409 RETIRE_REFUSED`): retired alone, it would never learn of it.

A database's home is the one server that may change its access lists and
its name; elsewhere those answer `409 NOT_HOME`, and the Access and Settings
tabs say where to change them. How long deletions are kept may change on
any server. The home moves as the directory's does: Make it the home (on the
home, to another holder), or, once the home's server was removed, Make this
the home on a server that holds it, pending until the other holders
acknowledge it, the earlier of two takeovers winning. Meanwhile its access
lists and name are frozen, and its page says so.

**When rounds fail.** After a round with a server fails, the next one
waits longer each time: 1, 2, 4 ... minutes, up to 15, and never less than
`syncIntervalSeconds`; after a round that works, it is back to the
interval. The Servers page says how many rounds failed and when the next
runs; Sync now runs one at once. For each server, it also shows the days
left before this server's replica of a database the two share may go stale:
the database's `purgeAfterDays` less the days since this server last took
another server's changes of it, the fewest of them, red under 7. A replica
that takes no changes for longer than that may miss deletions another replica
has purged, and then it is stale.

**After a start.** A database takes changes from the first moment: the
server knows from its bookmark whether the file is the latest (see An old
file put back). (0.7.1 and earlier made every shared database wait for a
first sync.) Two things wait until this server has synced once with another
server that holds them, whichever of the two runs the link:

- The directory, for changes people make: invitations, enabling and
  disabling, server admins, and a first login of someone invited. Logins of
  people the server knows work.
- A database whose bookmark is missing or damaged, if another server holds
  it. Reading works, and its page says so.

A change meanwhile answers `503 SYNC_PENDING` with `Retry-After`. A server
alone, or one that has just joined, waits for nothing. If no other server
can be reached, a server admin who knows that nobody put an old file back
can take changes at once (Take changes now, on the Servers page or the
database's page, or `POST /api/v0/server/writes/take`), logged with who.

**One version on each side.** Two servers can hold different versions of a
document that look the same to a sync, after an old file was put back and
written to without being noticed. When a sync brings such a version, each
server keeps its own in use and shows the other to the database's admins, on
the Backups tab. Choosing on one server settles it on all of them. Access
lists that differ this way are shown on the database's page, naming the
other server, and Keep this server's lists on the database's home settles
them.

**Whom this protects against.** Only let servers you trust into a
deployment:

- A server of the deployment that runs deliberately altered software is not
  protected against. It holds the databases it was given, and the others
  believe what it says about them.
- A server that hasn't heard yet that another server or a replica was
  removed can't act on it. It takes changes from that replica until the news
  arrives, and what it took stays.

**A bad replica.** A replica here that is stale, went back, was retired, or
is a backup put in place is brought up to date from another server that
holds the database: Bring it up to date or Get a new replica, on its page
(server admins), or `POST /api/v0/server/databases/{id}/new-replica`. The other
server retires the identity this replica had and makes a ticket. If the file
can, it joins the others again with everything it holds. If it can't (see
When a file is too old), a new replica takes its place, and the old file is
kept in `databases/replaced` for 30 days, to recover from (see Recovering).
Over a link this server runs it is done at once; when the other server runs
the link, it comes in that server's next round. This is also what to do on a
database's home whose replica went bad: the home stays where it is.

**Removing a server.** Remove, on the Servers page, is for a server that is
gone for good, never for one that is only offline. It is permanent: the
server's links are revoked on every server as the removal reaches each, its
replica of the directory and its replicas of databases are retired, so
anything it writes afterwards is refused everywhere, and its server ID can
never join again (a machine set up
anew joins as a new server). Whatever only that server held is lost unless a
backup of it survives elsewhere.

When the removed server was the home of the directory or of databases, the
server where it was removed offers to take over every one it holds, listing
the others with the servers that hold them; any remaining server that holds
one can (Make this the home). Changes the old home made but never sent are
lost. The new home is pending: it does no housekeeping until every other
remaining server has acknowledged it, so a takeover made at the same time
elsewhere can't go unseen. If two servers take it over at once, the
earlier takeover wins on every server (ties by server ID), and the other
says so and never acts as the home. A server admin can end the wait at once
(Make it the home now), logged with who, for when a server it waits for
can't be reached.

## The data directory

`--data DIR` (or `CROMDB_DATA`) names it on every command. It holds:

- `server.cromdb`: the server database, a CromDB database with the server's
  identity, settings, secrets and the list of databases it serves. Only the
  server itself ("cromdb-server") can read it, and it is never synced.
- `directory.cromdb`: the people who may use the server, also a CromDB
  database only the server can read.
- `databases/`: one file per database the server serves. The server
  database lists which file holds which database; a file it doesn't list is
  never served (the server logs it at start).

A data directory made by an earlier server, whose databases are at level 3
(cromdb 0.6.0's level), is raised to level 4 the first time this server
opens it: `server.cromdb` by the first command, the directory and each
database at the first start. Each raise is logged ("Raised the directory
(...) from level 3 to level 4"). It is one way: an earlier server can't open
the files afterwards. A database that can't be raised (one at level 2, say)
is logged and not served; the others are.

`serverDbPurgeAfterDays` (7 by default, 1 to 3650) is how many days
`server.cromdb` keeps a tombstone, such as an ended session's, before it may
be purged. The server applies it to `server.cromdb` at setup, at each
start, and when it is saved in the admin UI. Other databases keep their own setting (90 days unless changed).

On Linux and macOS the directory is made readable by its owner only. Secrets
(the provider's client secret) are stored in `server.cromdb` in plain text,
protected by those permissions.

**Stop the server before running `config` or `admin`.** The server reads its
settings and people when it starts, so changes made with them take effect at
the next start. Settings saved in the admin UI are different: see Settings
while it runs.
The server and every command lock the data directory's database files while
they use them, so a command run while the server is running, or a second
server on the same data directory, stops with "The server is running, or
another command is using this data directory. Stop it first." The lock is
SQLite's own: it goes when the program exits, however it exits. Keep the data
directory on a local disk; SQLite's locks aren't reliable on network file
systems.

## Maintenance

Once a day the server backs up, when backups are on (see Backups), and then
purges each database it holds: `server.cromdb`, the directory, then every
database it serves. A backup that fails is logged and recorded, and the
purge goes on. Purge removes tombstones (what a deleted document leaves)
older than the database's own setting, and change entries that later ones
replaced. After each purge the server measures the database's file: when at
least a quarter of it, and at least 64 MB, is free space, it compacts the
file, giving that space back to the disk. Compacting blocks the whole
server until it ends, which can take a while on a large database; that is
why it runs only then.

- **When.** At `maintenanceHour` (0 to 23, 3 by default) in
  `maintenanceTimeZone`: an IANA time zone such as `Europe/Paris` or `UTC`,
  or `local` (the default) for the server process's own zone (from `TZ` or
  the system). If the process's zone isn't known, the server uses UTC and
  says so at start, where it also logs when maintenance is due. The server
  checks a minute after it starts and then every hour, so a server that was
  down at that hour runs at its next check, once, however many days it
  missed. A day whose hour is skipped when clocks change still gets its run,
  right after the change; an hour that happens twice runs only the first
  time.
- **Log.** One line per database ("Purged database "Notes" (...): 12
  tombstones, 40 entries, horizon 1234, 35 ms"), and a line for each
  compaction (with the file's size before and after) and each failure. A failure on one database doesn't stop the
  others. Databases the server couldn't open are skipped, and the log says
  so. So is a database whose replica here takes no changes (stale, a backup
  put in place, rewound or retired): the engine purges no such replica, and
  the Status page says so as "Warning - Skipped: <why>".
- **Record.** The last run's results are kept in `server.cromdb`, and the
  admin UI's Status page shows them.
- **Who.** Maintenance runs as "cromdb-server", which is an admin of every
  database the server holds. It is the server's own housekeeping, done for
  no person: it reads nothing for anyone, and writes no document in a
  person's database.
- **Shutdown** during a run waits for the database it is on, and the run
  doesn't count: the next start runs it again.

## Backups

`--backups DIR` on `start` and `run` (or `CROMDB_BACKUPS`) names the backups
folder. Without one, backups are off. The Docker image's `compose.yaml` sets
it to `/backups`, a volume of its own.

The server makes a backup each night, at the start of maintenance, and when
a server admin asks (Back up now on the admin UI's Backups page, or
`POST /api/v0/server/backups`, which starts the backup and answers `202`
at once; `GET /api/v0/server/backups` says when it has finished and how it
went). While it is stopped, `cromdb-server backup --data DIR [--to DIR]`
makes one into `--to`, or else `CROMDB_BACKUPS`; it refuses while the
server runs, as every command does.

A backup never changes the data. The backup command converts nothing: a
database file an older server made, which `start` would raise, is skipped
and named with the reason, and if that is `server.cromdb` or the directory
the command stops before writing anything, saying to back it up with the
version that made it. Nor does it record its run in `server.cromdb`. Back up
with the version you run now before you upgrade.

- **A set.** Each backup is a folder in the backups folder, named by when it
  started in UTC (`2026-11-26T03-00-12Z`, with `-2` and so on for more in one
  second). It holds an engine backup of `server.cromdb`, `directory.cromdb`
  and each database in `databases/`, and `manifest.json`: the server's ID,
  deployment ID, name and versions, when the backup started and finished,
  and for each file its role, the database and instance it is a backup of,
  its size and its SHA-256. A database the server couldn't open, or whose
  backup failed, is skipped and named in the manifest with the reason. So
  is one whose replica here is read-only for good (rewound or retired) or is
  itself a backup put in place: the engine backs up no such replica. The sets
  made before hold it as it was.
- **Consistent.** Each file is copied in one transaction. Creating a
  database waits while a backup runs, so the server database's list of
  databases names exactly the files in the set. The files are copied one
  after another, not at one instant; the databases are independent, so they
  don't need to be.
- **Finished or not at all.** A backup writes into a folder ending in
  `.partial` and renames it when everything is in. One that fails removes
  its folder; one left by a crash is removed by the next backup. Before it
  starts, a backup checks the free space and refuses if the files won't fit.
- **Kept.** After each backup by the running server, the oldest sets beyond
  `backupKeep` (7 by default, 1 to 365, a setting that takes effect at once)
  are removed, except the sets that hold the newest `backupKeep` backups of
  a database the newest set skipped, whatever the reason: its replica here is
  read-only (retired, rewound, or a backup put in place), the server
  couldn't open it, or its backup failed. Its last backups from before are
  kept until a newer set includes it again; then its old sets are removed
  as usual. A database the server no longer has isn't counted. Sets stay
  whole. The Backups and Status pages list each skipped database, why, how
  many backups of it are kept and in which sets (`skippedDatabases` in both
  answers), and warn: "Warning - Skipped: "Paging" couldn't be opened
  (...). Its last 7 backups are kept until it is fixed." Only folders that
  are sets, with a manifest, are ever removed. The backup command never
  removes any.
- **Record.** The running server keeps the last backup's result in
  `server.cromdb`, and the Backups and Status pages show it. A refusal
  before the start (no backups folder: `409 BACKUPS_OFF`; the files won't
  fit: `507 BACKUP_NO_SPACE`) is the answer to Back up now instead; what
  goes wrong after the start is only in the record.
- **Not encrypted.** A set holds the client secret and everything else, as
  the data directory does. The files are readable by their owner only on
  Linux and macOS. Keep sets as safe as the data, and copy them somewhere
  else: the backups folder is on the same machine.
- **A pause.** While a database is copied the server answers nothing else,
  so a backup of a large database pauses the server for a moment.

### Restoring

Every restored file is adopted: it gets a new instance ID, and the instance
it was a backup of is retired in it, so it is never mistaken for the replica
that went on without it.

- **One database, while the server runs:** Restore on the admin UI's
  Backups page, or `POST /api/v0/server/backups/{name}/restore` with the
  `databaseId` (server admins). The set's file is checked against the
  manifest; the live file is closed and kept as
  `databases/replaced/<file>.<time>` for 30 days (maintenance removes it
  then); the set's file takes its place, adopted, and is opened. A database the
  server no longer has is registered again under its name in the set. If
  anything fails, the live file is put back as it was. It waits while a
  backup runs, and a backup waits for it. The database's access lists go
  back with it, to how they were at the backup. Requests that meet the
  restore get 503 `DATABASE_RESTORING` with `Retry-After`. A database other
  servers hold is never put back in place: see Restoring when servers sync.
- **A whole server, stopped:** `cromdb-server restore --data DIR --from
  SET` puts the set into `DIR`, which must be empty or missing. Every file
  is checked against the manifest first, then copied and adopted; the
  server keeps its `serverId` and `deploymentId`, and every session is
  ended, so everyone logs in again. Any failure removes what it wrote.
  `--check` (with no `--data`) does the same into a temporary folder and
  removes it: a set it passes restores. A set of a server that synced with
  others is refused, unless `--alone`: see below.

### Restoring when servers sync

A restored replica has a new instance ID, which the other servers don't
know. And in a whole data volume or a snapshot put back as it was, the
replica of the directory went back too, and the other servers refuse it for
good. So once servers sync:

- **One database other servers hold:** on the Backups page, its row in a
  set offers Get a new replica, then recover, instead of Restore (`POST
  .../restore` answers `409 RESTORE_REFUSED`, with the servers that hold
  it). This server gets a new replica from one of them (see A bad replica), then
  its admins recover from the set on its Backups tab, to bring forward what
  only the backup has.
- **A whole server:** it is set up anew instead. On another server, Remove
  the lost one, and take over the homes it had. Set the machine up anew
  with `setup --join` (or `CROMDB_JOIN`), with the same backups folder, and
  approve it. Add each database to it (Add to this server), then recover
  each from the newest set on its Backups tab. Nothing that only the lost
  server held after its last sync is lost while a set has it.
- **Every server gone:** `cromdb-server restore --alone` puts one server
  back from its set. Its changes then wait for a sync that can't come: take
  changes now on its Servers page, and remove the servers that are gone.
- Never put an old volume or a snapshot of a server back once it syncs with
  others: its replica of the directory is refused, and the server has to be
  set up anew. One database file is another matter: see An old file put back.

### An old file put back

Someone may put an old file of one database back into `databases/`, from a
file backup of the machine, say. The server notices at its next start,
before it writes anything to the file.

**How it notices.** For each database the server keeps a bookmark: how far
its changes had come. It is saved every few seconds while the database
changes, and always before a change leaves for another server. One bookmark
is in the data directory's `bookmarks` folder, and a second, saved about once
a minute, in the backups folder's `bookmarks`, so a whole data directory put
back is noticed too. Keep the backups on another volume than the data. If a
bookmark can't be saved, the Status page says so.

**What happens then.** The server goes on with the old file under a new
identity, so nothing saved in it can be mistaken for something the lost
file held. People can read and save. Nothing syncs with the other servers
until the replica is brought up to date. The log, the Status page and the
database's page say what was found, with the time of the file's last change
and of the last change this server knew of.

**What the button does.** Bring it up to date, on the database's page
(server admins), joins the file to the other servers' replicas again as a
new replica of the swarm. What was saved in the old file goes out to the
others, and what it lacked comes in. A document changed on both sides becomes
an ordinary conflict. The access lists are the ones the other servers have;
if the file's were different, the page shows how. There is nothing else to
do. If the other server runs the link, this happens in its next round.

**When a file is too old.** A file can't join when it was away longer than
deletions are kept (Purge deletions after, on the Settings tab), or when it
was written to after it went back without that being noticed, and another
server then refused it. The same button then puts a new replica in its place
and keeps the old file for 30 days. One step is left: on the database's
Backups tab, choose Recover from this file and decide each suspect. Then
choose Done with the old file. A file last used by 0.7.1 or earlier may
count as too old sooner, because it lacks a record this needs.

**When no other server holds the database.** The server goes on with the old
file, and everything works. If there is a backup from after the file's last
change, recover from it on the Backups tab, then choose Done with the old
file.

**What is lost.** Changes that were only in the newer file, and had reached
no other server and no backup, went with that file.

**What isn't noticed:**

- A whole machine put back, or the data and the backups put back together:
  the bookmarks went back with the files.
- A machine resumed from a snapshot with its memory: the server never
  started, so it never looked.
- Two running clones of one server: each has its own files and bookmarks,
  and both go on under one identity. Never run a clone of a server that is
  still in use.

Another server may still catch these at a sync. See Known issues in recovery
for what can go wrong before that.

### Recovering

What was written to a database after the backup it was restored from is
still in the file the restore kept aside. Recovering brings it forward: the
database's admins choose Recover on its Backups tab, or
`POST /api/v0/databases/{databaseId}/recover` with `{ "replaced": NAME }`
(or `{ "set": NAME }` for its backup in a backup set). The engine compares
every version in that file with the database and keeps each one only the
file has as a suspect, on this server's replica only, never replicated. It
works on a duplicate of the file, made in the data directory's `recovering`
folder and removed afterwards, so the file itself is only read. Nothing is
written to a document until an admin decides: accepting (as it is, or with
edits) writes the suspect's version as a new version, which needs the
access a save would; discarding drops it, and recovering from the same file
again never offers it. Decide each suspect (accept or discard it)
promptly, well within the database's purge time (its Settings tab: Purge
deletions after). A suspect left undecided for longer can, if accepted,
bring a deleted document back on this server only. A backup of the replica
the server holds now has nothing to recover:
`409 RECOVER_REFUSED`.

The same works for a replica that went back or was retired, which is read-only
for good: restore the database from a backup (or, when other servers hold
it, get a new replica from one of them), then recover from the file kept
aside. If you did that with 0.7.0 or earlier, recover from the file again:
those versions could take a change made on such a replica for one already here,
and not show it.

A database whose file is a backup someone put in place by hand can be made
the live replica (server admins, `POST /api/v0/databases/{databaseId}/adopt`),
only safely when no other replica of it is in use; when other servers hold it,
it gets a new replica instead (`409 ADOPT_REFUSED`).

### Known issues in recovery

- **An old file nobody noticed.** The server notices an old file put back at
  its start, and then no version is lost: see An old file put back. In the
  cases listed there under What isn't noticed, or after a server admin took
  changes without waiting while an old file was in place, changes made in the
  old state can use version stamps another server already holds for other
  changes. What happens to a document that was changed on both sides then
  depends on how many times:
  - As many changes in the old state as were lost: both versions are kept,
    and an admin chooses (see One version on each side).
  - Fewer: the version from the old state counts as an earlier one and is
    dropped when it syncs, without a word. Recovering from that file doesn't
    show it either.
  - More: it counts as a later one and takes the place of the other server's
    version, without a word.

  If three different versions have one stamp, the third may not be shown.

  The case to watch for is a whole machine put back and then used offline:
  its bookmarks went back with it, so it takes changes from its start, and no
  sync has shown yet that it is old. Never put a machine, a volume or a
  snapshot of a server back once it syncs with others (see Restoring when
  servers sync). If it happened anyway, let it sync before anyone saves on
  it: keep people off it until its Servers page shows a sync with a server
  that holds its databases. A server that saw later changes of it then
  refuses it, and nothing is lost without a word.
- **A suspect accepted late.** If a suspect is left undecided for longer
  than the database's purge time, and meanwhile the document is deleted
  and purged, accepting the suspect can bring the document back on this
  server only (see Recovering). Decide suspects promptly, or discard old
  ones.

## Updates

The update check is off unless a server admin turns it on: `updateCheck`,
under Updates in the admin UI's Settings, or `config set updateCheck yes`.
It takes effect at once. When it is on, the server asks GitHub a minute
later, and then once a day, for this repository's `server-vX.Y.Z` tags: one
unauthenticated `GET` of
`https://api.github.com/repos/skaife/cromdb/git/matching-refs/tags/server-v`,
saying only that it is `cromdb-server`. It sends nothing about this server
beyond that request. If a tag is newer than the running version, the Status
page says so, with a link to what changed (this package's
[CHANGELOG.md](CHANGELOG.md) at that tag) and the steps to upgrade. A check
that can't reach GitHub is logged once and tried again the next day; it
never blocks anything. The result is kept in memory only, so a restart
checks again. The server never downloads or installs an update.

### Upgrading

With Docker, see Upgrading in the [Docker guide](../../docker/README.md).
Run from this repository, stop the server, back up with the version you run
now and copy the data directory somewhere safe (a newer server may convert
the data at its first start, and an older one can't open it afterwards),
check out the new `server-vX.Y.Z`
tag, run `npm ci` and `npm run build`, and start it again.

Update the servers of a deployment one at a time, and wait until each one
syncs again (its row on the Servers page) before the next. 0.7.1, 0.8.0 and
0.8.1 servers sync with each other meanwhile. One thing waits: where every
server is linked only to one in the middle, a 0.7.1 server refuses that
middle server's database after it got a new identity (an old file put back,
or a new replica), until it is updated to 0.8.0 or later itself. Then it
goes on by itself.

### Releasing

The steps for a new version, X.Y.Z. The image goes out before the tag, so
that no server's update check announces a version that can't be pulled
yet.

0. On cromdb-vm, from `main` at the release commit (the one that raises
   `@cromdb/server` to X.Y.Z), once CI is green on it.
1. Build the image and run the smoke test:

   ```sh
   docker build -t ghcr.io/skaife/cromdb-server:X.Y.Z -t ghcr.io/skaife/cromdb-server:latest .
   node packages/server/scripts/docker-smoke.ts ghcr.io/skaife/cromdb-server:X.Y.Z
   ```

2. Log in to the registry (the password is a classic GitHub token with
   `write:packages`), push both tags (`compose.yaml` falls back to
   `latest`), and log out:

   ```sh
   docker login ghcr.io -u skaife
   docker push ghcr.io/skaife/cromdb-server:X.Y.Z
   docker push ghcr.io/skaife/cromdb-server:latest
   docker logout ghcr.io
   ```

3. Then an annotated tag on the release commit, pushed:

   ```sh
   git tag -a server-vX.Y.Z <commit> -m "@cromdb/server X.Y.Z"
   git push origin server-vX.Y.Z
   ```

A brand-new package on ghcr.io starts private: make it public once, in the
package's settings on GitHub.

## Login

The server logs people in with the provider set up by `setup`, using the
authorization code flow with PKCE (S256), state and nonce. Register at the
provider the redirect URI `<public URL>/auth/callback` and the post-logout
redirect URI `<public URL>/`, and give the client the `email` scope.
The provider may require PKCE, and should: in Keycloak, the client's
Require PKCE on, with PKCE Method S256.

A plain logout (`POST /auth/logout`) ends at `<public URL>/`. A logout can
come back to a page instead: `POST /auth/logout?returnTo=` takes a path on
this server (for an app served under a path, such as `/orders/`) or an
absolute URL on a listed origin (see Apps on other addresses). The server
then goes through the login service's logout and back by
`<public URL>/auth/logged-out`, which must also be registered at the login
service as a post-logout redirect URI. Without it, the login service
refuses such a logout; a plain logout needs nothing more. A `returnTo`
that isn't a safe path or a listed origin is a plain logout.

The server checks the ID token's signature against the provider's keys
(RS256 or ES256 only), its issuer, audience, authorized party, expiry and
issue time (60 seconds of clock difference allowed) and nonce, and wants an
email the provider has verified. It keeps no access or refresh token.

Who gets in:

- A login the server has seen before is that person, unless they are
  disabled.
- Otherwise, the one person invited with the login's email becomes active,
  with this login. Logins are never linked by email after that, so a second
  account with the same email is refused.
- Anyone else is refused, and nothing is written. So is everyone with an
  email that has more than one invitation, until a server admin revokes all
  but one.

## Settings while it runs

Server admins change the settings in the admin UI (or with
`PUT /api/v0/server/settings`), checked exactly as `config set` checks them:
the certificate and key files when they change, and a changed issuer
against its discovery document. An `http://` public address or issuer that
leaves this machine is saved only after a question (`allowPlainHttp`).

- **At once:** `serverName`, `sessionIdleMinutes` and `sessionMaxDays`
  (sessions already open are judged by the new lengths from their next
  request), the three maintenance settings, `updateCheck`, `backupKeep`,
  `syncIntervalSeconds` and `allowedOrigins`.
- **At the next start:** `publicUrl`, `listen`, `tls`, `trustProxy`,
  `oidcIssuer`, `oidcClientId` and the client secret. The settings page
  marks each of these "restart", and says when one is saved but not yet in
  effect. A replaced client secret counts as waiting too, until the next
  start. When the server was started with `--listen` (as the Docker image
  is), the page shows that address read only: the `listen` setting isn't
  used then.

The client secret is write-only: it can be replaced, and is never shown or
returned. **Restart** (`POST /api/v0/server/restart`) stops the server
cleanly, as on SIGTERM, and exits 0, so that what supervises it starts it
again. The server offers it only when the environment variable
`CROMDB_RESTART_ON_EXIT` is `1`, which says something will (a container
that restarts, or a systemd unit with `Restart=always`). Without it the
route answers `409` (`NOT_SUPERVISED`) and the page asks you to restart the
server yourself.

## Sessions

A session lasts until it has gone unused for `sessionIdleMinutes` (12 hours
by default) or is `sessionMaxDays` old (7 days), whichever comes first.
Logging out, or being disabled, ends it. The cookie is HttpOnly and
SameSite=Lax; with an https public URL it is `__Host-cromdb-session` and
Secure. Sessions are kept in `server.cromdb` under a hash of their ID, so
they survive a restart.

The time a session was last used is written at most every 15 minutes, and
at shutdown. After a crash a session can end up to 15 minutes early, never
late.

## Apps on other addresses

A web app can be served by another server and still call this one's API
from the person's browser, with the person's session: for example the app
at `https://app.home.example.org` and CromDB at
`https://db.home.example.org`. The browser sends CromDB's session cookie
with the app's calls only when the two are on the same site: the same
scheme, and the same registrable domain (`home.example.org` and
`example.org` both count as `example.org`). The same host on another port
is the same site too, so a development server on `http://localhost:5173`
calling CromDB on `http://localhost:8080` works, and so does one on
`http://192.168.1.20:5173` calling `http://192.168.1.20:8080`. A different
IP address is a different site, even for the same machine.

A server admin lists each app's address in `allowedOrigins`, on the
admin UI's Settings page or with
`cromdb-server config set allowedOrigins "https://app.home.example.org"`
(several separated by commas or spaces; `""` empties the list). Each is
exact: scheme, host and port, no path, no `*`. The list takes effect at
once, and is this server's own: with two or more servers, list the app on
each server it calls.

- The server answers CORS for a listed origin on `/api/v0/`: its exact
  origin in `Access-Control-Allow-Origin`, with credentials, `ETag` and
  `Retry-After` readable, errors included. A preflight is kept 10 minutes,
  so an origin taken off the list stops working soon. An origin that isn't
  listed gets no CORS headers, and its changes are refused (`403`
  `BAD_ORIGIN`) as before.
- Never for the server-admin routes (settings, people, invitations,
  servers, backups, restart and the rest): those answer only the server's
  own pages, even for a server admin using a listed app. Nor for the routes
  other servers call.
- Login and logout come back to the app. `/auth/login?returnTo=` takes an
  absolute URL on a listed origin; `POST /auth/logout?returnTo=` does too,
  by `<public URL>/auth/logged-out`, which must be registered at the login
  service (see Login). Any other address returns to `/`.
- An app on another site gets no cookie, so every call it makes is `401`.
  The server says so in the answer (`details.reason` `CROSS_SITE`), so the
  app can tell the person instead of sending them to log in again and
  again. Apps on other sites need API tokens, which come later.

When the list is saved, the server warns about an app on another site
(sign-in won't reach it), and about plain `http://` next to `https://` or
off this machine (a page can be changed on the way, scripts included).

**What listing an origin means.** Every script on that origin acts as the
person signed in to CromDB in that browser, with all their access to
databases, reading and writing. A cross-site scripting hole in the app is
one in CromDB for its users. List only apps you run and trust, served over
`https://`.

CromDB works under one public name, its public URL: the login callback,
the cookie and the checks on where a request comes from all use it. Other
names for the same server are not supported, and listing one as an app
does not make the admin UI work there.

## The API

Everything under `/api/v0` is JSON, and needs a session except `health`,
`openapi.json`, `server/about`, `server/joining` and the routes other
servers call, under `peer/`. `GET /api/v0/openapi.json` describes every route, its
request and each response (OpenAPI 3.1).

- `GET /server/about`: the server's name, for anyone, logged in or not.
- `GET /me`: the person logged in, and the server's name.
- `GET /people/{personId}`: a person's ID and display name, for anyone.
  `GET /people/cards?ids=a,b,c` gives up to 100 of them at once. There is
  no list of people for anyone but server admins.
- Server admins only: `GET /people` (search by email or name),
  `GET /people/{personId}/details`, `POST /people/{personId}/disable` and
  `/enable`, `PUT /people/{personId}/server-admin`, and `GET`, `POST` and
  `DELETE` on `/invitations`. The last active server admin can't be disabled
  or lose the role through the API; `cromdb-server admin grant` is the way
  back.
- Server admins only: `GET` and `PUT /server/settings` (every setting
  but the client secret, as saved and as in effect now; see Settings while
  it runs), `PUT /server/client-secret` (write-only), `POST
  /server/restart`, `GET /server/status` (the versions, the update check's
  result, the databases the server couldn't open, the last maintenance run,
  the last backup, and the free space where the data and the backups are),
  and `GET` and `POST /server/backups` (the sets, and Back up now; see
  Backups).
- Server admins only, the Servers page (see Servers that sync):
  `GET /server/servers`, `POST /server/join-requests/{requestId}/approve`
  and `/refuse`, `POST /server/servers/{serverId}/sync`, `/link` and
  `/remove`, `POST /server/links/{linkId}/revoke`, and
  `POST /server/directory-home/move`, `/take-over` and `/confirm`.
- Server admins only, databases across servers: `GET /server/databases`
  (the catalog), and `POST /server/databases/{databaseId}/add`, `/add-here`,
  `/remove`, `/home/move`, `/home/take-over` and `/home/confirm`. Each
  database's own routes give its `home`, and `PUT .../acl` and a new name in
  `PUT .../settings` answer `409 NOT_HOME` on a server that isn't its home.
- `GET /server/joining`, for anyone, while the server waits to join a
  deployment: what its waiting screen shows. Every other route answers
  `503 JOINING` meanwhile.
- Under `/api/v0/peer/`, for other servers: `GET info` (for anyone),
  `POST join` and `join/status` (signed by the joining server), `POST
  token` (signed by a server of the deployment), and, with a link's token,
  `POST token/rotate`, `GET status`, `POST
  sync/{databaseId}/hello`, `export`, `position` and `apply`, and the
  tickets: `GET tickets`, `POST tickets/deliver` and `tickets/request`.

Databases (`{db}` is the database's ID):

- `GET /databases`: the databases you can see, with what you may do in each
  (`visible`, `read`, `write`, `create`, `admin`). Server admins also see
  the ones the server couldn't open, such as a database at another level
  than 3.
- `POST /databases` (server admins): makes a database. You are its first
  admin, creator, writer and reader, and nobody else has access until you
  change its ACL. `cromdb-server` is an admin too, for syncing between
  servers and for maintenance.
- `GET /databases/{db}`: one database, with what you may do in it. Both
  give its `state`: `ok`, or `stale`, `backup`, `rewound` or `retired` for
  a replica that takes no changes. Every route that would change such a
  database answers `409 READ_ONLY`.
- `GET` and `PUT /databases/{db}/acl` (the database's admins): its five
  lists, `admins`, `creators`, `writers`, `readers` and `noAccess`, replaced
  all together. The server refuses an ACL without `cromdb-server` in
  `admins`, or with it in `noAccess`. It also refuses `anonymous` in any
  list: the server has no anonymous sessions, so `anonymous` would admit
  nobody here but everyone on a replica opened outside a server. Use `*` for
  everyone who logs in.
- `GET /databases/{db}/summary`: how many replicas the database has, and
  how many documents in conflict you can read, counted up to 1000
  (`conflictsCapped` says when there are more). It reads every such
  document, so it is slow for a large database.
- `GET /databases/{db}/settings`: the database's name, `purgeAfterDays`,
  level, its file's size and free space (`space`), and when maintenance
  last compacted it (`compactedAt`). `PUT` (the database's admins) changes the name and
  `purgeAfterDays`. The name is shared by every server that holds the
  database, and only the database's home changes it (`409 NOT_HOME` on
  another). `purgeAfterDays` is shared by every replica: when two admins
  change it before their replicas sync, the larger value wins, and saving it
  again sets it on every one.
- `GET /databases/{db}/replicas`: every replica this server's replica knows
  of, which one is this replica, how far this replica is known to hold each
  other one's changes (`knownThrough`), each one's `status` (`active` or
  `retired`) and `introducedBy`, and whether this replica is stale.
- `POST /databases/{db}/replicas/{instanceId}/retire` (the database's
  admins): retires another replica for good, so its changes are refused
  from then on. This server's own replica can't be retired here
  (`409 RETIRE_REFUSED`).
- `GET /databases/{db}/backups` (the database's admins): its backups in the
  backup sets, the files restores replaced, and how many suspects wait.
  `POST /databases/{db}/recover`, `GET /databases/{db}/suspects`, and
  `POST .../suspects/{key}/accept`, `/accept-content` and `/discard` (see
  Recovering). `POST /databases/{db}/adopt` (server admins) makes a backup
  put in place the live replica. `POST /databases/{db}/old-file/done` (server
  admins) ends the notice of an old file put back.
- `GET /databases/{db}/access-differences` (the database's admins): access
  lists another replica had that aren't in use here, and
  `POST .../access-differences/dismiss` when they have been seen.

Documents, in a database you can see:

- `POST /databases/{db}/documents`: makes one. `readers` and `writers`
  default to `["*"]`, everyone the database admits; the database's lists
  always come first, so a document can only narrow them.
- `GET`, `PUT` and `DELETE /databases/{db}/documents/{id}`.
  Every document the API returns has `updatedOn`, the instance ID of the
  replica it was last changed on, and `inConflict`, whether it has
  conflict versions to resolve.
- `POST /databases/{db}/find`: documents you can read that match a filter,
  in pages (`limit` 50 by default, at most 1000; pass `next` back as
  `after`). It is a POST because the filter is JSON, and it changes
  nothing.
- `GET /databases/{db}/documents/{id}/conflict`: every version of a
  document in conflict that you can read, and `POST .../conflict/resolve`
  with `{ "chooseId" }`, `{ "content", ... }` or `{ "delete": true }`.

CromDB decides every access to a database, its ACL and its documents, for
the person logged in; the server never acts as `cromdb-server` for anyone.
A database you can't see (not in any of its lists, or in `noAccess`) is
`404` on every route, exactly as one that doesn't exist.

Changes need `If-Match` with the version from `ETag`; a version that is no
longer current is `412` (`STALE_VERSION`). Every request that
changes something must come from the server's own pages: its `Origin` must
be the public URL's (or, without `Origin`, `Sec-Fetch-Site: same-origin`),
or a listed app's on the routes apps may call (see Apps on other
addresses).
Request bodies must be `application/json`, at most 1 MB. Errors are
`{ "error": { "code", "message", "details"? } }`.

## The admin UI

The server serves the built admin UI (`packages/admin-ui`) at `/`: its page
for `/` and for any other path outside `/api/`, `/auth/` and `/assets/`
whose last part has no dot, so a link into the UI works on reload; and its
files under `/assets/`. The page is never cached; the files, named by their
content, are cached for good. The page's Content-Security-Policy allows only
the server's own scripts, styles, fonts and API, nothing inline, and forms
to the server and the login provider (where logging out goes). If the UI
isn't built, `/` says so and the API works as before.

To work on the UI, run the server's dev server, which uses a fake login
provider with a page of people to pick from (Ada Admin is the server
admin; Frank and Gina are invited but never log in), and the UI's own dev
server, which reloads on every change and passes `/api` and `/auth` on. A
new dev data directory gets one maintenance run at once, which makes a
backup into a folder beside it, for the Status and Backups pages, and four sample databases of Ada's: "Sales tickets", with a document in conflict; "Paging",
with 120 documents; "Conflicts", with documents in conflict to resolve,
one of them with a version only Ned Newcomer can read; and "Team access",
with an ACL that shows the Access tab's warnings.

```sh
npm run build
npm run dev:server -w @cromdb/server   # http://127.0.0.1:8080, data in a temporary folder
npm run dev -w @cromdb/admin-ui        # open http://localhost:5173
```

The dev server is for development and tests only. It is not part of the
server's build.

## Docker

The image `ghcr.io/skaife/cromdb-server` runs one server, with its data in
the `/data` volume, its backups in `/backups` when `CROMDB_BACKUPS` names it
(as `compose.yaml` does), and port 8080 inside the container. The guide, with the
Compose file and the variables, is [docker/README.md](../../docker/README.md).
It covers setting up Keycloak beside it, HTTPS, backups and upgrades.

To build it from this repository:

```sh
docker build -t cromdb-server .
node packages/server/scripts/docker-smoke.ts cromdb-server   # Linux: a smoke test
```

## HTTPS

Choose one in setup:

- The server serves HTTPS itself, with a certificate file and key file (PEM).
  The public URL must start with `https://`.
- A reverse proxy in front serves HTTPS, and the server serves plain HTTP to
  it (`--no-tls`, usually with `--trust-proxy yes`).
- Plain HTTP only. If the public URL isn't on the same machine, setup warns
  that everything crosses the network unencrypted and needs
  `--allow-plain-http`, or a typed yes.

## Setup without a terminal

```sh
CROMDB_CLIENT_SECRET=... cromdb-server setup --data /srv/cromdb \
  --deployment new --server-name "Our server" \
  --public-url https://db.example.com:8443 \
  --tls-cert /etc/letsencrypt/live/db.example.com/fullchain.pem \
  --tls-key /etc/letsencrypt/live/db.example.com/privkey.pem \
  --trust-proxy no --listen 0.0.0.0:8443 \
  --issuer https://id.example.com/realms/example --client-id cromdb \
  --admin-email admin@example.com
```

The client secret can also come from `--client-secret-file FILE`. Setup
prints the redirect URIs to register at the provider.
