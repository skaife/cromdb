# Try CromDB Server: two servers in one command

> **For trying only. Never for real data.** This setup has known
> passwords, a client secret everyone can read, plain HTTP, and Keycloak
> in development mode. It listens on this machine only. For a real
> setup, follow the [Docker guide](../README.md).

It starts three containers on your machine:

- **Keycloak**, the login provider, from Keycloak's own image, with a
  ready-made realm (`realm/cromdb-try-realm.json`) holding three people.
  Keycloak is not part of CromDB: a real setup runs its own.
- **Alpha**, a CromDB Server that starts a new deployment, at
  <http://localhost:18080>.
- **Beta**, a second CromDB Server that asks to join Alpha's deployment,
  at <http://127.0.0.1:18081>. It uses 127.0.0.1 rather than localhost
  so that the two servers keep separate logins in one browser.

They use the exact CromDB image a real install uses.

## What you need

Docker with Compose: Docker Desktop on Windows or macOS, or Docker Engine
on Linux. Nothing else listening on ports 18080, 18081 or 18180 (see
[Other ports](#other-ports) if something is).

## Start

In this folder:

```sh
docker compose up -d --wait
```

The first start downloads the images and takes a minute or two.

## Walkthrough

The people in the realm (all with verified email addresses):

| Person | Log in as | Password    | Email             |
|--------|-----------|-------------|-------------------|
| Alice  | `alice`   | `alice-try` | alice@example.com |
| Bob    | `bob`     | `bob-try`   | bob@example.com   |
| Carol  | `carol`   | `carol-try` | carol@example.com |

Alice is Alpha's first server admin. Bob and Carol can log in only once
someone invites them.

1. **Log in on Alpha.** Open <http://localhost:18080> and log in as
   `alice`.
2. **Let Beta join.** Open <http://127.0.0.1:18081>: Beta says it is
   waiting to join, and shows two fingerprints. On Alpha, open
   **Servers**: Beta's request is there. Check that the fingerprints
   match what Beta shows, then **Approve**. Beta joins the deployment,
   and the people Alpha knows can now log in on Beta too. Log in on Beta
   as `alice`.
3. **Share a database.** On Alpha, open **Invitations** and invite
   `bob@example.com`. Open **Databases**, make a **New database** (say,
   Field notes), and on its **Access** tab add Bob, ticking **Creator**,
   **Writer** and **Reader**, then save. Then add it to Beta: on Beta's
   **Databases** page, choose **Add to this server** next to it (or **Add
   to server** on the database's **Replicas** tab on Alpha).
4. **Write on one, read on the other.** In a private window, open
   <http://127.0.0.1:18081> and log in as `bob`. Open Field notes and
   write a document. Back on Alpha, as Alice, the document is there
   (servers sync every minute; **Sync now** on the **Servers** page does
   it at once). Edit it on Alpha, and see the edit on Beta.
5. **Optional: a server that was stopped.** Stop Beta:

   ```sh
   docker compose stop beta
   ```

   Write or edit something on Alpha. Start Beta again:

   ```sh
   docker compose up -d --wait beta
   ```

   Beta catches up at its next sync. Until it has synced, a database
   another server holds takes no writes on it, and its page says so.

## Clean up

```sh
docker compose down -v
```

This removes the three containers and the trial's own volumes
(`try-alpha-data`, `try-alpha-backups`, `try-beta-data`,
`try-beta-backups`), and nothing else. Keycloak keeps nothing outside its
container. A real setup's volumes (`cromdb-data`, `cromdb-backups`) are
never touched.

## Other ports

Each address is the same for your browser and for the servers, so a port
appears in more than one place. To use other ports, change every
`18080`, `18081` or `18180` in `compose.yaml` (each port appears in
`ports`, in `--listen` and the health check, and in the URLs) and in
`realm/cromdb-try-realm.json` (the redirect URIs), then start again from
nothing with `docker compose down -v` and `docker compose up -d --wait`.

## How it works

All three containers share Keycloak's network, so `localhost` and
`127.0.0.1` mean the same place inside them as in your browser: the
login provider has one address everyone uses, with no host names to set
up. The ports are published on this machine's own address only, so
nothing here can be reached from the network.

## A real setup

The [Docker guide](../README.md) sets up a server for real use: HTTPS,
your own login provider, backups and upgrades, and
[Running two or more servers](../README.md#running-two-or-more-servers).
