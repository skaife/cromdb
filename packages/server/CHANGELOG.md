# Changelog

CromDB Server, the `@cromdb/server` package and the `ghcr.io/skaife/cromdb-server` image. Each release is tagged `server-vX.Y.Z`. While it is 0.x, a release may change settings or behavior; this file says what to look out for.

## 0.8.1

Newer libraries, and corrected guides. The server itself works as before, and its API hasn't changed.

To look out for:

- Back up with 0.8.0 before you upgrade, as always.
- Several servers: update one at a time, and wait until each syncs again before the next. 0.8.0 and 0.8.1 servers sync with each other.

Changed:

- SQLite is 3.54.1 (before: 3.53.4). This is engine 0.9.1 (see [its changes](https://github.com/skaife/cromdb/blob/main/packages/engine/CHANGELOG.md)).
- The libraries for signing in (openid-client 6.9.1), for checking requests (ajv 8.21.0) and for telling whether an app is on the same site (tldts 7.6.10), and the one the admin UI's pages are built on (react-router 8.5.5), are newer.

Corrected in the guides:

- [Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md) and the shopping list example now say that the server's `/auth/logged-out` address must be registered with the login provider. Without it, Sign out ends on the provider's error page.
- The Docker guide says where Keycloak 26.8.4 lists its realms.

## 0.8.0

An old database file that someone puts back is noticed at the next start, and one button brings it up to date with everything that was saved in it.

To look out for:

- Back up with 0.7.1 before you upgrade, as always.
- Several servers: update one at a time, and wait until each syncs again before the next. 0.7.1 and 0.8.0 servers sync with each other. Where every server is linked only to one in the middle, a 0.7.1 server refuses a database of that middle server after it got a new identity there, until it is updated too. Then it goes on by itself.
- Keep the backups on another volume than the data, as the Docker guide's `compose.yaml` does. The server now keeps a small record there too, to notice a whole data volume put back.
- Names in the API that called a replica or a backup a copy have changed, and the old ones are gone: see Breaking changes in the API below. Reading, saving and finding documents, conflicts, people and signing in are as before, so an app on `@cromdb/client` 0.1.0 that uses only those works as it is.
- A database no longer waits for a first sync after every start. Only one whose file the server can't tell is the latest still waits. Changes to people and invitations wait as before.

New:

- The server notices an old file of a database put back, before it writes to it, and goes on with it: people can read and save. The Status page and the database's page say what was found and from when it is.
- Bring it up to date, on the database's page, joins the file to the other servers' replicas again. What was saved in it goes out, what it lacked comes in, and a document changed on both sides is a conflict to settle. If the file is too old for that, a new replica takes its place and the file is kept for 30 days to recover from.
- Get a new replica does the same for a replica that takes no changes: it keeps what the file holds when it can.
- When two servers hold different versions of a document that look the same to a sync, each shows the other's to the database's admins on the Backups tab, and choosing on one server settles it on all. Access lists that differ this way are shown on the database's page.
- The API has `listAccessDifferences`, `dismissAccessDifferences` and `oldFileDone`; a database has `oldFile`, a suspect `sameClock` and `fromName`, and the server's status what it found at its start.

Breaking changes in the API, old name and new name:

- `POST /api/v0/server/databases/{catalogId}/new-copy` is now `POST /api/v0/server/databases/{catalogId}/new-replica`, and its operation `getNewCopy` is `getNewReplica`.
- A database's `newCopy` is now `newReplica`.
- `thisCopy`, in a database's list of replicas, is now `thisReplica`.
- `copies`, in a database's backups (`GET /api/v0/databases/{databaseId}/backups`), is now `backups`, and `ofThisCopy` in each is `ofThisReplica`.
- The schema `NewCopyMade` in `openapi.json` is now `NewReplicaMade`.

What servers send each other hasn't changed.

Changed:

- One set of words everywhere: a database, its replicas, the swarm (all the replicas of one database, nothing to do with Docker Swarm), a copy (a different database) and the deployment. What was called a server's copy of a database is now its replica. Get a new copy is now Get a new replica.

Fixed:

- Getting a second new replica of a database no longer drops versions that still wait for a decision on the Backups tab.
- A server learns of another's new replica also when the server that made it isn't linked to it.

Known limits: the server can't notice a whole machine put back, the data and backups volumes put back together, a machine resumed from a snapshot, or two running clones of one server. The [README](https://github.com/skaife/cromdb/blob/main/packages/server/README.md#known-issues-in-recovery) says what can go wrong then. This is engine 0.9.0 (see [its changes](https://github.com/skaife/cromdb/blob/main/packages/engine/CHANGELOG.md)).

## 0.7.1

Fixes for changes a power cut could take back, for recovering, and for a database's settings on several servers, and clearer messages.

To look out for:

- Upgrade every server of a deployment. 0.7.0 and 0.7.1 servers sync as before, but one still on 0.7.0 keeps its own value of a setting that differs, and can still lose changes in a power cut.
- If you recovered from a copy that went back (one put back from a volume or snapshot copy, say) with 0.7.0 or earlier, recover from the same copy again while it is kept: changes made on it may not have been shown.
- Each change waits for the disk. On a slow one, such as an SD card, and on some Windows machines, many small changes one after another take longer than before: a single save isn't noticeable, but 1,000 separate ones can take 20 to 30 seconds.

Fixed:

- A change is on the disk before the server says it is saved. Before, a power cut or a crash of the machine could lose the last changes, even ones another server already had, and the server was then a copy that went back. Restored files and backup sets are on the disk too before the server goes on.
- Recovering from a copy that went back shows the changes made on it afterwards as suspects. Some were taken for changes already here and dropped without a word.
- A suspect shows its readers and writers when they differ from the document's here.
- Purge deletions after, on a database's Settings tab, could end up different on different servers when admins changed it on several of them before they synced, and stayed so. Now every server ends with the larger value. Servers that already differ settle at their first syncs after the upgrade. Saving the setting again, on any server, sets it on all of them. This is engine 0.8.2 (see [its changes](https://github.com/skaife/cromdb/blob/main/packages/engine/CHANGELOG.md)).

Changed:

- Asking the API for a database by its name says that databases are addressed by ID, and where to find it.
- The Settings tab says that saving Purge deletions after again sets it on every copy.
- Apps on other addresses, on the Settings page, says what counts as the same site: the same host on another port does, a different IP address doesn't.

## 0.7.0

Web apps on other addresses of the same site.

To look out for:

- An app on another address needs its origin listed in `allowedOrigins` on each server it calls.
- For logout to come back to a page (an app on another address, or an app served under a path on the server's own address), register `<public URL>/auth/logged-out` at the login service as a post-logout redirect URI. A plain logout works as before, so setups without such apps need nothing new.
- Listing an origin lets every script on it act as the person signed in. List only apps you run and trust, over https.

New:

- The `allowedOrigins` setting: the exact addresses (scheme, host, port) of web apps whose pages may call the API with the person's session. Set on the Settings page, under Apps on other addresses, or with `config set allowedOrigins`; it takes effect at once. Warnings for an app on another site (sign-in won't reach it) and for plain http.
- CORS for listed origins on `/api/v0/`, errors included, with `ETag` and `Retry-After` readable. Never on the server-admin routes or the routes other servers call.
- Login and logout come back to the app: `returnTo` may be an absolute URL on a listed origin, and logout goes through the login service and back by `/auth/logged-out`. Logout takes a path on this server too.
- A listed app on another site gets `401` with `details.reason` `CROSS_SITE`, so it can say why instead of asking to log in again.
- The Docker guide's "Apps on another address": host names, HTTPS, the list, the login service and what fails on another site.

## 0.6.0

Servers that sync: two or more servers make one deployment.

To look out for:

- Every server of a deployment needs 0.6.0 or later. A 0.5.0 server can't join one, and 0.5.0 runs only on its own.
- A reverse proxy in front of a server must let bodies of up to 32 MB through on `/api/v0/peer/`, where servers sync. Many proxies stop at 1 MB unless told otherwise.
- Never put a copy of the data volume, or a snapshot of the machine, back in place once a server syncs with others: its copies went back, and the other servers refuse them for good. A server that syncs is set up anew to join instead (the Docker guide's "Running two or more servers").
- Known issues: two problems in restoring and recovering, described in the server README's "Known issues in recovery". Everyday syncing and editing aren't affected.

New:

- Joining. A new server is set up to join a deployment (`setup --join URL`, or `CROMDB_JOIN` in Docker), asks to join when it starts, and waits until a server admin on the other server compares the two servers' key fingerprints and approves it on the Servers page.
- The directory of people is shared: someone invited on one server logs in on every server, and a server admin is one everywhere.
- Databases on several servers. A server admin adds a database to another server (its Replicas tab, or Add to this server on the Databases page), and the servers sync it every minute, or at once with Sync now. Each database has a home, which alone changes its access lists and name; the home can be moved, and taken over once its server is removed.
- The Servers page: the servers of the deployment, their links, join requests, Remove for a server gone for good, and the directory's home.
- After a start, a server holds writes to the databases other servers hold until it has synced with one of them, which catches most copies that went back before they write anything. A server that can't be reached is tried again later, waiting longer each time.
- Get a new copy: a copy on this server that went back or was retired is replaced by a copy from another server that holds the database, then recovered from.
- When a server is lost: a page under Servers that lists the databases held on one server only, what losing each other server would mean, and the steps.
- The server's messages say "1 database", "1 person" and "1 session" instead of "1 databases".
- The warning for a database whose backups are kept says how it ends: once it is restored or gets a new copy.

## 0.5.0

To look out for:

- Backups are off unless the server has a backups folder. The guide's `compose.yaml` now gives it one: the `cromdb-backups` volume, at `/backups`, named in `CROMDB_BACKUPS`. A server set up with the 0.4.0 `compose.yaml` makes no backups until you take the new one (or add the volume and the variable to yours).
- Back up before upgrading: once a newer version has opened the data, an older one can't. The backup to keep is the one the version you run now makes.
- Compaction now follows a file's free space (a quarter of the file, and at least 64 MB), not the number of entries purged.

New:

- Backups. Each night, at the start of maintenance, the server backs up its settings, the people and every database as one set in the backups folder; Back up now on the Backups page (or `POST /api/v0/server/backups`) makes one at once. `backupKeep` (7 by default) says how many sets are kept. With the server stopped, `cromdb-server backup` makes one too, and changes nothing in the data.
- Restoring. One database while the server runs, from the Backups page: the file it replaces is kept for 30 days, and requests that meet the restore get 503 `DATABASE_RESTORING` with `Retry-After`. A whole server with `cromdb-server restore`, the server stopped; `--check` tries a set without restoring it.
- Recovering. After a restore, what only the replaced file (or another backup of the database) holds comes back as suspects on the database's Backups tab, for its admins to accept, accept with edits, or discard.
- Each copy's state: stale, a backup put in place, rewound, or retired, with a badge in the databases list and a banner on the database's pages, which then change nothing. A backup put in place by hand can be made the live copy (server admins).
- Retiring a replica, from the database's Replicas tab, which also shows each replica's status and which replica introduced it.
- The database's Settings tab shows its file size, the free space in it, and when it was last compacted.
- A database the newest backup skipped (read-only, couldn't be opened, or its backup failed) keeps the sets that hold its last `backupKeep` backups until a newer set includes it again. The Backups page marks those sets "Kept", and the Status page warns: `Warning - Skipped: "Paging" couldn't be opened (...). Its last 7 backups are kept until it is fixed.`
- Maintenance and backups skip a copy the engine can't purge or back up, and say why on the Status page ("Warning - Skipped: ..."), instead of failing on it each night.

## 0.4.0

- The update check: a new setting, `updateCheck`, off unless turned on (in the admin UI's Settings, under Updates, or with `config set updateCheck yes`). When on, the server asks GitHub about once a day whether a newer version is published, and the Status page says so, with what changed and the steps to upgrade. It only reads the reply. It never downloads or installs anything.
- Leaving a screen with unsaved changes asks first: the menu, a tab, a link, the back button, or another document. Closing or reloading the tab still gets the browser's own question.
- Beside a conflict's versions, the documents list shows only the titles. The other columns come back when the conflict view closes.
- The header shows a new server name as soon as it is saved.
- A replaced client secret counts as waiting for a restart, so Restart now and the waiting note appear.
- A listen address given when the server was started (`--listen`, as the Docker image does) is shown read only in Settings, and no longer looks like a setting waiting for a restart forever.
- The Docker guide's restore steps put the backup into the volume Compose made, so `docker compose up` no longer warns that the volume "already exists but was not created by Docker Compose". The guide says how to make that warning go for a volume made by the old steps.

## 0.3.0

The first published release.

- The Docker image, `ghcr.io/skaife/cromdb-server`, with a Compose file and a guide (`docker/README.md`).
- `cromdb-server run`, which the image runs: on an empty data directory it sets up from `CROMDB_*` variables, then starts.
- `cromdb-server health`, for the image's health check.
- The server keeps an idle connection open 65 seconds, longer than a proxy's usual 60.

## 0.2.0

Not published.

- Settings while it runs: server admins read and save the settings in the admin UI or the API. Some take effect at once, the rest at the next restart.
- The client secret can be replaced, never read.
- Restart from the admin UI, when something starts the server again (`CROMDB_RESTART_ON_EXIT=1`).
- The admin UI's Settings, Status and Servers pages.

## 0.1.0

Not published.

- `cromdb-server setup`, `start`, `config`, `admin grant` and `version`.
- Login through an OpenID Connect provider, sessions and logout.
- The API under `/api/v0`: people, invitations, databases, their access lists, documents and conflicts.
- A daily purge of every database, and compaction after a large one.
- The admin UI at `/`: databases, documents, conflicts, access, replicas, people and invitations.
