# CromDB Server in Docker

> **Status: 0.x, early.** The image runs one CromDB Server. Servers can
> join one another, share the directory of people, and hold replicas of the
> same databases. Not for production use. Settings and the shape of
> the data may change before 1.0. The image is built for linux/amd64 only
> for now.

The image `ghcr.io/skaife/cromdb-server` holds the server and its admin UI.
It serves on port 8080 inside the container, keeps everything in the
`/data` volume, and backs itself up into the `/backups` volume. On its first start, with an empty volume, it sets itself up
from `CROMDB_*` variables. After that it only starts.

The login provider is not in the image. Run one on its own: Keycloak is
shown below, and any OpenID Connect provider that verifies email addresses
will do.

To try two servers and a login provider in one command, for trying only,
see [try](try/README.md).

This guide covers running the image. It leans on
[the server's README](https://github.com/skaife/cromdb/blob/main/packages/server/README.md)
for what the server does and its settings. Apps that use the server are
in the READMEs of
[@cromdb/client](https://github.com/skaife/cromdb/blob/main/packages/client/README.md)
and [@cromdb/vue](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md),
and [Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md)
builds one step by step.

Contents: [What you need](#what-you-need) ·
[The address of the login provider](#the-address-of-the-login-provider) ·
[Keycloak](#keycloak) · [First start](#first-start) ·
[After the first start](#after-the-first-start) · [HTTPS](#https) ·
[Commands](#commands) · [Restart](#restart) · [Backups](#backups) ·
[Upgrading](#upgrading) ·
[Running two or more servers](#running-two-or-more-servers) ·
[Behind a proxy](#behind-a-proxy) ·
[Apps on another address](#apps-on-another-address) ·
[Without Compose](#without-compose) · [Variables](#variables) ·
[Your first app](#your-first-app)

## What you need

- Docker with Compose: Docker Desktop on Windows or macOS, or Docker Engine
  and its Compose plugin on Linux.
- An OpenID Connect provider, such as Keycloak.
- The two files beside this guide: `compose.yaml` and `.env.example`.

## The address of the login provider

**The server and the people's browsers must reach the login provider at the
same URL, the issuer URL.** The server checks the provider at that URL from
inside its container, the browser is sent there to log in, and the tokens
name it. If the two see different addresses, setup or login fails.

So the issuer can't be `http://localhost:...`: inside the container,
localhost is the container itself. Use a name or address that works from
both sides:

- a DNS name, such as `https://id.example.com`;
- the host's address on your network, such as `http://192.168.1.20:8180`;
- on Docker Desktop (Windows and macOS), `http://host.docker.internal:8180`.
  Docker Desktop makes that name reach the host from containers, and adds
  it to the host's own hosts file (Settings, General, "Add the
  \*.docker.internal names to the host's /etc/hosts file", on by default),
  so the browser reaches it too. If the browser can't open it, see below.

Then tell the provider that same URL, so the issuer it puts in its
discovery document and tokens matches. For Keycloak that is its hostname
option (`--hostname`, or `KC_HOSTNAME`), shown below.

An issuer or public URL that is plain `http://` and not on the same machine
needs `CROMDB_ALLOW_PLAIN_HTTP=yes`. Everything then crosses the network
unencrypted, so use it only on a network you trust, or for a try.

### When the browser can't open host.docker.internal

Containers always reach `host.docker.internal` through Docker itself. The
browser needs a line for it in the host's hosts file. If Docker Desktop's
setting is off, or can't be turned on (a per-user install of Docker
Desktop on Windows can't change the hosts file), add the line yourself.
`127.0.0.1` is right for the browser, since the provider's published port
is on the same machine, so both sides still use the same issuer URL.

On Windows, in PowerShell run as administrator. The first command shows
whether the name is there already; add the line only if it shows nothing:

```powershell
Select-String -Path "$env:windir\System32\drivers\etc\hosts" -Pattern "docker.internal"
Add-Content -Path "$env:windir\System32\drivers\etc\hosts" -Value "`r`n127.0.0.1 host.docker.internal"
```

To remove it afterwards (this removes every line naming
host.docker.internal, so only if you added the line yourself):

```powershell
$hosts = "$env:windir\System32\drivers\etc\hosts"
(Get-Content $hosts) | Where-Object { $_ -notmatch "host\.docker\.internal" } | Set-Content $hosts
```

On macOS, in Terminal (asks for your password):

```sh
grep docker.internal /etc/hosts
sudo sh -c 'printf "\n127.0.0.1 host.docker.internal\n" >> /etc/hosts'
```

and to remove it: `sudo sed -i '' '/host\.docker\.internal/d' /etc/hosts`.

## Keycloak

This runs Keycloak in development mode, enough to try the server. For real
use, follow Keycloak's own guide for running it in production.

```sh
docker run -d --name keycloak -p 8180:8080 --restart unless-stopped \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=admin -e KC_BOOTSTRAP_ADMIN_PASSWORD=change-me \
  quay.io/keycloak/keycloak:26.8.4 start-dev --hostname http://host.docker.internal:8180
```

On Linux, or anywhere without Docker Desktop, put the host's address or
DNS name in `--hostname` instead (`http://192.168.1.20:8180`, say). In
PowerShell, put each command on one line, or end lines with a backtick
instead of a backslash.

Open `http://host.docker.internal:8180/admin` (or the address you chose)
and log in with the bootstrap admin. If the browser can't open that
address, see "When the browser can't open host.docker.internal" above.
Then:

1. **A realm.** Manage realms, at the top of the menu on the left, then
   Create realm. Name it `cromdb`.
   The issuer URL is then `http://host.docker.internal:8180/realms/cromdb`.
2. **A client.** In the cromdb realm: Clients, Create client.
   - Client type OpenID Connect, Client ID `cromdb`. Next.
   - Client authentication **On**. Authentication flow: Standard flow only.
     Require PKCE **On**, which shows PKCE Method S256: the server always
     uses PKCE with S256, and this makes Keycloak insist on it. Next.
   - Valid redirect URIs: the server's public URL followed by
     `/auth/callback`, such as `http://localhost:8080/auth/callback`.
     Valid post logout redirect URIs: the public URL followed by `/`, such
     as `http://localhost:8080/`. Save. (For logouts that come back to an
     app, add one more later: see
     [Apps on another address](#apps-on-another-address).)
   - The Credentials tab shows the Client secret. It goes in
     `CROMDB_CLIENT_SECRET` (or a file, see below).

   The client has the `email` and `profile` scopes by default; the server
   needs both.
3. **The first server admin.** Users, Create new user.
   - Username of your choice, Email: the address you will put in
     `CROMDB_ADMIN_EMAIL`, First name and Last name.
   - **Email verified: On.** The server only lets in people whose email
     the provider has verified. Without it, the first login is refused
     with this page:

     > Your email address is not verified with the login service, so you
     > can't log in here yet.

     and the server log says
     `Login refused (unverified): the ID token's email is not verified (email_verified)`.
     Turn Email verified on for the user and log in again.
   - Create. Then the Credentials tab, Set password, Temporary **Off**.

Everyone else is invited from the admin UI later, and needs a user in this
realm with a verified email of their own.

## First start

Copy the two files to a folder of their own, and make `.env` from the
example:

```sh
cp .env.example .env
```

Fill in `.env`. For a try on Docker Desktop with the Keycloak above:

```sh
CROMDB_VERSION=0.8.1
CROMDB_SERVER_NAME=Our CromDB Server
CROMDB_PUBLIC_URL=http://localhost:8080
CROMDB_ALLOW_PLAIN_HTTP=yes
CROMDB_ISSUER=http://host.docker.internal:8180/realms/cromdb
CROMDB_CLIENT_ID=cromdb
CROMDB_CLIENT_SECRET=the client secret from Keycloak
CROMDB_ADMIN_EMAIL=you@example.com
```

`CROMDB_ALLOW_PLAIN_HTTP=yes` is needed here for the issuer, which is
plain HTTP and not on the container's own machine. The public URL is
`http://localhost:8080` because the browser runs on the same machine as
Docker.

Start it:

```sh
docker compose up -d
docker compose logs -f
```

On the first start the log says it is setting up from the variables, and
shows the redirect URIs to register at the provider (the ones above). If a
variable is missing or wrong, the log names each one, nothing is written,
and the container stops; fix `.env` and run `docker compose up -d` again.
If the provider can't be reached yet (Keycloak still starting, say), the
log says so and Docker starts the container again after a pause, until it
can.

Then open the public URL, log in as the admin email, and invite people
from the admin UI.

`docker compose ps` shows the container as healthy once the server
answers. The health check is `cromdb-server health` inside the container;
it reads no data.

## After the first start

The settings, the client secret among them, now live in the server's own
database in the volume. The setup variables in `.env` are not read again;
each start logs which ones are set and ignored.

- **Remove `CROMDB_CLIENT_SECRET` from `.env`** after the first start, so
  the secret isn't left in a plain file. To replace the secret later, use
  the admin UI's Settings page.
- Or never put it in `.env`: put the secret in a file and use a Compose
  secret. Uncomment the `secrets` lines in `compose.yaml`, put the secret
  in `client-secret.txt` beside it, and set
  `CROMDB_CLIENT_SECRET_FILE=/run/secrets/client_secret` in `.env`
  instead of `CROMDB_CLIENT_SECRET`. On Linux, the file must be readable
  by the container's user (uid 1000).
- Change settings in the admin UI (Settings), or with `config set` (see
  Commands), not in `.env`.

## HTTPS

Choose one.

**1. HTTPS in the server.** Put the certificate (with its chain) and the
key in a folder, uncomment `./certs:/certs:ro` in `compose.yaml`, and set
in `.env`:

```sh
CROMDB_PUBLIC_URL=https://db.example.com
CROMDB_TLS_CERT=/certs/fullchain.pem
CROMDB_TLS_KEY=/certs/privkey.pem
```

and publish the port as `"443:8080"` in `compose.yaml`. Renewed files are
picked up within a minute, without a restart. Two things to watch with
certbot:

- certbot's `live/` files are links into `archive/`. Mount the whole
  `/etc/letsencrypt` folder (`/etc/letsencrypt:/certs:ro`, then
  `CROMDB_TLS_CERT=/certs/live/db.example.com/fullchain.pem`), not
  `live/` alone, or the links point nowhere inside the container.
- certbot writes the key readable by root only, and the server runs as uid
  1000. Either copy both files somewhere with a deploy hook and give them
  to uid 1000:

  ```sh
  # /etc/letsencrypt/renewal-hooks/deploy/cromdb.sh
  install -o 1000 -g 1000 -m 0644 "$RENEWED_LINEAGE/fullchain.pem" /srv/cromdb/certs/fullchain.pem
  install -o 1000 -g 1000 -m 0600 "$RENEWED_LINEAGE/privkey.pem" /srv/cromdb/certs/privkey.pem
  ```

  and mount `/srv/cromdb/certs:/certs:ro`, or let a reverse proxy handle
  HTTPS (2).

**2. A reverse proxy in front** (Caddy, nginx, Traefik) serves HTTPS, and
the server serves plain HTTP to it inside Docker's network:

```sh
CROMDB_PUBLIC_URL=https://db.example.com
CROMDB_TRUST_PROXY=yes
```

with no TLS variables. Put the proxy in the same Compose project or Docker
network and send it to `http://cromdb:8080`. Remove the `ports` lines, so
port 8080 is reachable only through the proxy. See also
[Behind a proxy](#behind-a-proxy).

**3. Plain HTTP** on a network you trust: an `http://` public URL and
`CROMDB_ALLOW_PLAIN_HTTP=yes`. Cookies are then not marked Secure.

## Commands

The server's commands run in a container of their own on the same volume.
The server must be stopped first: it locks the data while it runs, and a
command refuses to run beside it.

```sh
docker compose stop
docker compose run --rm cromdb config list
docker compose run --rm cromdb config set sessionIdleMinutes 240
docker compose run --rm cromdb admin grant someone@example.com
docker compose start
```

`admin grant` makes someone a server admin, inviting them if they are
unknown. It is the way back in when no server admin can log in.
`cromdb-server help` (`docker compose run --rm cromdb help`) lists every
command.

## Restart

Some settings take effect only after a restart; the admin UI's Settings
page marks them and offers Restart now. In the container, Restart makes the
server stop cleanly and exit, and Docker's restart policy starts it again.
That needs `restart: unless-stopped` (as in `compose.yaml`) or
`restart: always`. With `on-failure` or no policy, the server stays
stopped after Restart, because it exits normally. If you run it without a
restart policy, set `CROMDB_RESTART_ON_EXIT=0` in `.env` to hide the
button.

## Backups

The server backs itself up while it runs. Each night's maintenance starts
with a backup, and Back up now on the admin UI's Backups page makes one at
once. Backups go to the `cromdb-backups` volume, which `compose.yaml` mounts
at `/backups` and names in `CROMDB_BACKUPS`. Without `CROMDB_BACKUPS`,
backups are off.

Each backup is a set: a folder named by when it started, in UTC, such as
`2026-11-26T03-00-12Z`. It holds the server's settings and secrets
(`server.cromdb`), the people (`directory.cromdb`), every database
(`databases/`), and `manifest.json`, which lists each file with its size
and SHA-256. A folder ending in `.partial` is a backup that hasn't
finished; the next backup removes it. The newest 7 sets are kept, and
older ones are removed after each backup: change the number with Backups
to keep on the Settings page (`backupKeep`). When the newest set skipped
a database, for whatever reason (it is read-only, the server couldn't open
it, or its backup failed), the sets that hold its last 7 backups are kept
too, until a newer set includes it again. The Backups page marks them
"Kept", and the Status page warns, for example:

    Warning - Skipped: "Paging" couldn't be opened (<reason>). Its last 7 backups are kept until it is fixed.

The Backups page lists the sets, and the Status page shows the last one
and the free space.

While a database is being copied the server answers nothing else, so a
backup of a large database pauses the server for a moment.

**A backup is as sensitive as the data volume.** It holds the login client
secret and everything else, and isn't encrypted. Anyone who can read it can
read every database and every person's details. If a set leaks, change
the client secret at the login provider, and then in the admin UI's
Settings.

**Copy the sets somewhere else regularly.** The backups volume is on the
same machine as the data. It protects against mistakes and damaged files,
not against losing the machine. To copy every set into
`cromdb-backups.tar.gz` in the current folder, with the server running:

```sh
docker run --rm --user root --entrypoint tar -v cromdb-backups:/backups:ro -v "${PWD}:/out" ghcr.io/skaife/cromdb-server:0.8.1 czf /out/cromdb-backups.tar.gz -C /backups .
```

To back up while the server is stopped, run the backup command. It makes
one set in the same volume, never removes older ones, and never changes
the data: a file made by an older server, which this one would convert at
its first start, is left as it is and named in the set as skipped (or,
for the server's own files, the command stops and says so):

```sh
docker compose stop
docker compose run --rm cromdb backup
docker compose start
```

### Restoring

A restored file never takes back the identity it was a backup of: it gets
a new instance ID, and the one it was a backup of is marked retired in it.
So it can't be mistaken for the replica that went on without it.

**One database, while the server runs.** On the Backups page, choose
Restore… next to a set, then Restore next to the database. The database
goes back to how it was when that backup finished. What was written to it
since then isn't in it, and its access lists go back to how they were then
too: check them after restoring. Someone given access since then loses it,
and someone removed since then has it again. The file as it was is kept in
the data volume, in `databases/replaced`, for 30 days, and then removed. A
database the server no longer has is added back under its name in the set.
The database's Backups tab has the same Restore, next to each of its
backups. A database other servers hold isn't put back: its row offers Get a
new replica, then recover instead, which gets a new replica from one of those
servers, then you recover from the set as below.

**Getting back what a restore left out.** What was written to the database
after that backup is still in the file kept aside. On the database's
Backups tab, choose Recover from this file next to it: every version only
that file has is listed as a suspect, beside the document as it is now,
the fields that differ marked. Accept one to write it as a new version of
the document (as it is, or with your edits), or discard it. Nothing changes
until you choose, and the file itself is only read. Decide each suspect
promptly, well within the database's purge time (its Settings tab: Purge
deletions after). A suspect left undecided for longer can, if accepted,
bring a deleted document back on this server only.

**The whole server, with it stopped.** The restore command puts a set
back into an empty data volume: the server's settings and secrets, the
people and every database. The server keeps its identity, every file gets
a new instance ID, and every session ends, so everyone logs in again.
Check the set first, then empty the volume, then restore (the set's name
here is an example):

```sh
docker compose stop
docker compose run --rm cromdb restore --check --from /backups/2026-11-26T03-00-12Z
docker run --rm --user root --entrypoint sh -v cromdb-data:/data ghcr.io/skaife/cromdb-server:0.8.1 -c "find /data -mindepth 1 -delete"
docker compose run --rm cromdb restore --from /backups/2026-11-26T03-00-12Z
docker compose start
```

`--check` restores the set into a temporary folder and removes it again: it
writes nothing where it counts, and says whether the set is whole. A
server that synced with others isn't restored this way (the command
refuses it): set it up anew to join, as the server README's
[Restoring when servers sync](../packages/server/README.md#restoring-when-servers-sync)
shows. Emptying
the volume deletes the data as it is now; to keep a way back to it, copy
the whole volume first (below). A set copied out earlier goes back into the
`cromdb-backups` volume the same way it came out, with `tar` the other way.

### A replica that takes no changes

A database's banner says when the server's replica of it takes no changes,
and the databases list marks it. Stale: it needs a new replica from another
server that holds it (Get a new replica, on its banner), then recover from
the old file kept aside. Rewound (a sync found it went back) or retired:
it is read-only for good; restore it from a backup and recover from the
file the restore keeps aside, as above, or, when other servers hold it,
get a new replica from one of them and recover the same way. Backups and the nightly
maintenance leave such a replica alone and say so on the Status page; the
sets made before hold it as it was.

Since such a replica can't change, newer sets add nothing for it: its last
backups from before it went read-only are what matters. So the sets that
hold its newest 7 backups (`backupKeep`) are kept past that count, as for
any skipped database (see Backups above). The Status page warns, for
example:

    Warning - Skipped: "Paging" is read-only (rewound). Its last 7 backups are kept until a backup includes it again, once it is restored or gets a new replica.

Restoring the database from one of those sets is the way back, or, when
other servers hold it, a new replica from one of them. Once a backup
includes it again, its old sets are removed as usual.

### An old database file put back

If someone puts an old file of a database back into the data volume, the
server notices at its next start. It goes on with the file, so people can
read and save, and the Status page and the database's page say so.

- **Another server holds the database:** choose Bring it up to date on the
  database's page. What was saved in the old file goes out to the others,
  and what it lacked comes in. If the page then says one step is left, the
  file was too old for that: recover from it on the Backups tab.
- **No other server holds it:** recover from the newest backup set on the
  Backups tab, then choose Done with the old file.

The server keeps a record of how far each database had come in both volumes,
so it can notice even the whole data volume put back, but not both volumes
put back together, a whole machine put back, or a machine resumed from a
snapshot. Never run two clones of one server. The server README's
[An old file put back](../packages/server/README.md#an-old-file-put-back)
says more.

### Copying the whole volume (one server only)

This copies the volume `cromdb-data` as it is, and puts it back in place.
That is right for a server on its own, and for moving one to another
machine as long as the old one is never started again. Never put such an
archive back once the server syncs with others: its replica of the directory
would have gone back, and the other servers would refuse it for good. The
Status page says so if it happens. A
server that syncs is set up anew instead, and its databases recovered from
its backup sets: the server README's
[Restoring when servers sync](../packages/server/README.md#restoring-when-servers-sync)
shows how. Stop the server for a moment to copy it to a file in the current
folder:

```sh
docker compose stop
docker run --rm --user root --entrypoint tar -v cromdb-data:/data:ro -v "${PWD}:/backup" ghcr.io/skaife/cromdb-server:0.8.1 czf /backup/cromdb-backup.tar.gz -C /data .
docker compose start
```

(`${PWD}` works in both a Linux or macOS shell and PowerShell.) To put it
back, from `cromdb-backup.tar.gz` in the current folder:

```sh
docker compose down
docker compose create
docker run --rm --user root --entrypoint sh -v cromdb-data:/data -v "${PWD}:/backup" ghcr.io/skaife/cromdb-server:0.8.1 -c "find /data -mindepth 1 -delete && tar xzf /backup/cromdb-backup.tar.gz -C /data"
docker compose up -d
```

`docker compose create` makes the container without starting it, and the
volumes too if there aren't any yet, so this also works on a new machine.
The `docker run` line empties the volume and fills it from the archive.

If `docker compose up` warns that the volume `cromdb-data` "already exists
but was not created by Docker Compose", it was made by an earlier version
of these steps (with `docker volume create`). It works as it is. To make
the warning go, copy it first (above), then run `docker compose down` and
`docker volume rm cromdb-data`, and put the archive back as above: Compose
makes the volume again, as its own.

`docker compose down` and `docker compose stop` keep the data and the
backups. **`docker compose down -v`, `docker volume rm cromdb-data` and
`docker volume rm cromdb-backups` delete them.**

Keep the volumes Docker named volumes, as `compose.yaml` has them. A folder
from the host (`./data:/data`) works on Linux if uid 1000 can write it,
but not on Docker Desktop for Windows: SQLite's file locking, which keeps
two programs from writing the same data, isn't reliable on folders shared
from Windows into Docker's Linux machine, and it is slow there.

## Upgrading

An upgrade replaces the container. The data stays in the volume.

1. **Back up first, with the image you run now, before you pull the new
   one** (Back up now, or the backup command with the server stopped; see
   Backups). A newer server may convert the data on its first start, and
   that is one way: an older image can't open the data afterwards. So the
   backup you may need is the one the current image makes. A newer
   image's backup command never converts anything either, but it can only
   skip the files it would convert, not back them up. To go back,
   set the old version in `.env` again and restore that set with it.
2. Set the new version in `.env` (`CROMDB_VERSION=...`), then:

   ```sh
   docker compose pull
   docker compose up -d
   ```

While CromDB is 0.x, a new version may change settings or behavior; read
its notes before upgrading.

With several servers, update one at a time, and wait until each syncs again
(the Servers page) before the next. Where every server is linked only to one
in the middle, a 0.7.1 server refuses a database of that middle server after
it got a new identity there, until it is updated too. Then it goes on by
itself.

To hear of a new version, turn on Updates in the admin UI's Settings. The
server then asks GitHub about once a day whether a newer version is
published, and the Status page says so, with these steps. It sends nothing
about your server beyond that request, and it never upgrades itself.

## Running two or more servers

Two or more servers can make one deployment: they share the directory of
people, so everyone invited on one logs in on every one, with the same
login. Every server needs version 0.6.0 or later. A database is on the
server it was made on until a server admin adds it to another (its
Replicas tab, or Add to this server on the Databases page). The server
README's
[Servers that sync](../packages/server/README.md#servers-that-sync) says
how it works; here is how to run them.

**Keep each important database on at least two servers.** Then losing one
server loses none of it. A database on one server only is lost with that
server, unless a backup of it survives.

### Adding a server

One login provider serves every server: the same realm and the same
client.

1. Register the new server at the login provider: in Keycloak, add its
   public URL followed by `/auth/callback` to the client's Valid redirect
   URIs, and its public URL followed by `/` to the post logout ones. Each
   server has its own pair of entries; the client keeps them all.
2. Give the new server its own folder with `compose.yaml` and `.env`,
   on its own machine or on another port. Its `.env` names a server of the
   deployment instead of a login provider and a first admin:

   ```sh
   CROMDB_JOIN=https://db1.example.com
   CROMDB_SERVER_NAME=Second server
   CROMDB_PUBLIC_URL=https://db2.example.com
   CROMDB_CLIENT_SECRET=the client secret from Keycloak
   ```

   The issuer and the client ID come from the server it joins
   (`CROMDB_CLIENT_ID` may name another client). On the same machine as
   another server, change its `compose.yaml` in two places: the port
   (`"8081:8080"`, say, and that port in its public URL), and the volume
   names at the end (`cromdb2-data` and `cromdb2-backups`, say), which are
   fixed so the guide's commands work. Two servers must never share a
   volume. In the guide's commands, use that server's volume names.
3. Start it. Its log, and its page in the browser, show its key fingerprint
   and the other server's, and say it waits for approval. Nobody can log in
   there yet.
4. On the server it named, open the admin UI's Servers page as a server
   admin. The new server is listed under Asking to join. Compare both
   fingerprints with the new server's page, then Approve. A few seconds
   later the new server opens for logins.

A third server joins the same way, naming any server of the deployment.

The new server syncs with the one it joined every 60 seconds
(`syncIntervalSeconds`), making every call itself, so only that one has to
be reachable from it. Every server is listed on each one's Servers page,
with how the last sync went. When a server can't be reached, it is tried
less often, up to every 15 minutes, until it answers again.

After a restart, databases take changes at once. Changes to people and
invitations wait until the restarted server has synced with another one,
which normally takes a few seconds. If the other servers can't be reached, a
server admin can take changes at once on the Servers page.

**Only let servers you trust into a deployment.** One that runs deliberately
altered software is not protected against. And a server that hasn't heard yet
that another was removed takes changes from it until the news arrives; what
it took stays.

### Proxies between servers

Servers send each other batches of changes of up to 32 MB, under
`/api/v0/peer/`. A proxy in front of a server must let those through:
see [Behind a proxy](#behind-a-proxy).

### Backups on each server

Each server backs up what it holds into its own backups volume: its
settings and secrets, the directory, and its replica of each database it
holds. A database on two servers is in the sets of both. Copy each
server's sets somewhere else, as for one server (see [Backups](#backups)).

Never put a server that syncs back from a set, or from an archive of its
data volume, while other servers run: its replica of the directory would have
gone back, and the other servers refuse it for good. The server README's
[Restoring when servers sync](../packages/server/README.md#restoring-when-servers-sync)
says what to do instead, for one database, for a whole server, and for
when every server is gone.

### Removing a server

Remove a server from the deployment (Remove, on the Servers page of
another server) only when it is gone for good. It is permanent:

- Its links are revoked, and anything it writes from then on is refused
  by every server.
- It can never join again. A machine set up anew joins as a new server.
- Whatever only it held is lost, unless a backup of it survives.
- What it was the home of (the directory, or a database's access lists
  and name) is frozen until another server takes the home over. Remove
  offers that at once.

A server that is only offline needs nothing: it syncs again when it is
back.

### If a server is lost

On a server that is still running, the Servers page links to **When a
server is lost**. It lists the databases at risk (on one server only),
what losing each server would mean, and the steps. In short: remove the
lost server, take over the homes it had, then set its machine up anew to
join, with the same backups folder, add each database to it, and recover
each from the newest set on its Backups tab.

### Known issues in recovery

- **An old state nobody noticed.** The server notices an old database file
  or an old data volume at its start. It can't notice both volumes put back
  together, a whole machine put back, a machine resumed from a snapshot, or
  two running clones of one server. Changes made in such a state can take the
  place of another server's changes to the same documents, or be dropped,
  without a word. The server README's
  [Known issues in recovery](../packages/server/README.md#known-issues-in-recovery)
  says exactly when. The case to watch for is a whole machine put back and
  then used while it can't reach the other servers: after putting back a
  whole machine, let it sync before anyone saves on it. Restoring from the server's own backup sets isn't
  affected. Never put a volume or a snapshot of a server back once it syncs
  with others (see
  [Copying the whole volume](#copying-the-whole-volume-one-server-only)).
- **A suspect accepted late.** If a suspect is left undecided for longer
  than the database's purge time, and meanwhile the document is deleted
  and purged, accepting the suspect can bring the document back on that
  server only (see [Restoring](#restoring)). Decide suspects promptly, or
  discard old ones.

## Behind a proxy

The server keeps an idle connection open for 65 seconds, longer than the 60
seconds most proxies and load balancers keep theirs. So the proxy always
closes an idle connection first, and never sends a request on a connection
the server is just closing. If your proxy keeps idle connections to the
server longer than 65 seconds, lower its setting below that.

Servers that sync send each other batches of changes of up to 32 MB, under
`/api/v0/peer/`. Many proxies refuse request bodies over 1 MB unless told
otherwise; the Servers page then says the proxy refused a request as too
large (HTTP 413). Raise the limit for that path. In nginx:

```nginx
location /api/v0/peer/ {
    client_max_body_size 33m;
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Caddy sets no limit unless you add one. If you did, keep it at 33 MB or
more for that path:

```
db1.example.com {
    request_body /api/v0/peer/* {
        max_size 33MB
    }
    reverse_proxy 127.0.0.1:8080
}
```

## Apps on another address

A web app served somewhere else (its own container, a static file host)
can call CromDB from the person's browser, with the person's session.
The browser sends CromDB's session cookie with the app's calls only when
the two are on the same site, so set them up like this:

- **Host names, on one domain.** For example the app at
  `https://app.home.example.org` and CromDB at
  `https://db.home.example.org`: both end in `example.org`, so they are
  one site. The same host on another port is the same site too, whether a
  name or an IP address: an app on `https://db.home.example.org:8443`, or
  on `http://192.168.1.20:5173` beside CromDB on
  `http://192.168.1.20:8080`, works. A different IP address is a different
  site, even for the same machine, so to put the app on another machine,
  use names.
- **The same scheme on both**, and HTTPS: an `http://` app next to an
  `https://` CromDB is another site. Serve CromDB over HTTPS as in
  [HTTPS](#https), with its own certificate or behind the proxy, and the
  app the same way. Each name needs a certificate, or one certificate
  for `*.home.example.org` covers them all.
- **The list.** A server admin lists the app's address on the admin UI's
  Settings page, under Apps on other addresses, or with a command:

  ```sh
  docker compose stop
  docker compose run --rm cromdb config set allowedOrigins "https://app.home.example.org"
  docker compose start
  ```

  Each entry is exact: scheme, host and port, no path. A change on the
  Settings page takes effect at once. With two or more servers, list the
  app on each server it calls.
- **The login service.** For logout to come back to the app, register
  `<public URL>/auth/logged-out` as one more post-logout redirect URI,
  beside `<public URL>/`. In Keycloak: Clients, `cromdb`, Valid post
  logout redirect URIs, such as `https://db.home.example.org/auth/logged-out`.
  An app served under a path on CromDB's own address (`/orders/`, say)
  that logs out back to itself needs it too. Logging out without coming
  back to a page needs nothing more, so setups without such apps need no
  change.

Something wrong? The Troubleshooting tables of
[@cromdb/client](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#troubleshooting)
and [@cromdb/vue](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md#troubleshooting)
go from what the app shows to the cause.

**On another site.** An app on `https://app.example.com` calling CromDB
on `https://db.example.org` is on another site. The browser sends it no
cookie, so every call is refused (`401`, error code `CROSS_SITE`), and
signing in again doesn't help. The app should tell the person it can't
use CromDB from where it is served. Apps on other sites need API tokens,
which come later. When the list is saved, the server warns about an app
on another site, and about plain `http://`.

**What listing an app means.** Every script on that address acts as the
person signed in to CromDB in that browser, with all their access to
databases, reading and writing. A cross-site scripting hole in the app is
one in CromDB for its users. List only apps you run and trust, served over
HTTPS. The server-admin pages and routes are never open to listed apps.

**One public name.** CromDB works under its public URL only: the login,
the cookie and the checks on where a request comes from all use it.
Reaching the same server itself by another name, or by its IP address when
the public URL has a name, is not supported, and listing that address as
an app doesn't make the admin UI work there. This is about the server's
own address; apps on other addresses work as above.

## Without Compose

The same thing with `docker run`:

```sh
docker volume create cromdb-data
docker volume create cromdb-backups
docker run -d --name cromdb --restart unless-stopped -p 8080:8080 \
  --env-file .env -e CROMDB_BACKUPS=/backups \
  -v cromdb-data:/data -v cromdb-backups:/backups --stop-timeout 60 \
  ghcr.io/skaife/cromdb-server:0.8.1
```

Commands then run as
`docker run --rm --env-file .env -v cromdb-data:/data ghcr.io/skaife/cromdb-server:0.8.1 config list`,
with the server stopped (`docker stop cromdb`).

## Variables

Read only on the first start, with an empty volume, except where noted. An
empty value counts as not set.

| Variable | What | |
| --- | --- | --- |
| `CROMDB_JOIN` | The address of a server whose deployment this one joins, instead of starting a new one (see Running two or more servers) | |
| `CROMDB_SERVER_NAME` | The server's name, shown to people | needed |
| `CROMDB_PUBLIC_URL` | Where people reach the server | needed |
| `CROMDB_ALLOW_PLAIN_HTTP` | `yes` to allow an `http://` public URL or issuer that isn't on this machine | |
| `CROMDB_TLS_CERT`, `CROMDB_TLS_KEY` | Certificate and key files for HTTPS in the server: both or neither | |
| `CROMDB_TRUST_PROXY` | `yes` behind a reverse proxy; `no` if not set | |
| `CROMDB_ISSUER` | The login provider's issuer URL | needed, but not with `CROMDB_JOIN` |
| `CROMDB_CLIENT_ID` | The client at the provider | needed, but not with `CROMDB_JOIN` |
| `CROMDB_CLIENT_SECRET` | The client's secret | this or the next |
| `CROMDB_CLIENT_SECRET_FILE` | A file holding the client's secret | |
| `CROMDB_ADMIN_EMAIL` | The first server admin, invited at setup | needed, but not used with `CROMDB_JOIN` |
| `TZ` | The time zone for the daily maintenance hour; UTC if not set. Read on every start | |
| `CROMDB_RESTART_ON_EXIT` | `1` in the image: Restart is offered. Read on every start | |
| `CROMDB_BACKUPS` | The backups folder: `/backups` in `compose.yaml`, where the `cromdb-backups` volume is. Without it, backups are off. Read on every start | |
| `CROMDB_VERSION` | Not read by the server: the image version `compose.yaml` runs | |

The server always listens on port 8080 in the container, whatever its
listen setting says, so the published port keeps working.

## Your first app

With the server running,
[Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md)
goes from here to a small notes app in Vue: a database and its ID, the
app's address listed, and the code.
