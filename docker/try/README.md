# Try CromDB Server: two servers in one command

> **For trying only. Never for real data.** This setup has known
> passwords, a client secret everyone can read, plain HTTP, and Keycloak
> in development mode. It listens on this machine only. For a real
> setup, follow the [Docker guide](../README.md).

It starts five containers on your machine:

- **Keycloak**, the login provider, from Keycloak's own image, with a
  ready-made realm (`realm/cromdb-try-realm.json`) holding three people.
  Keycloak is not part of CromDB: a real setup runs its own.
- **Alpha**, a CromDB Server that starts a new deployment, at
  <http://localhost:18080>.
- **Beta**, a second CromDB Server that asks to join Alpha's deployment,
  at <http://127.0.0.1:18081>. It uses 127.0.0.1 rather than localhost
  so that the two servers keep separate logins in one browser.
- **Family Shopping**, the example app in
  [examples/shopping-list](../../examples/shopping-list/README.md), twice:
  at <http://localhost:18082>, where it talks to Alpha, and at
  <http://127.0.0.1:18083>, where it talks to Beta. Docker builds it on
  the first start, with `@cromdb/client` and `@cromdb/vue` from npm, and
  serves it with nginx (`shopping-list/`).

The servers use the exact CromDB image a real install uses.

## What you need

Docker with Compose: Docker Desktop on Windows or macOS, or Docker Engine
on Linux. Nothing else listening on ports 18080 to 18083 or 18180 (see
[Other ports](#other-ports) if something is).

## Start

In this folder:

```sh
docker compose up -d --wait
```

The first start downloads the images, builds the app and takes a minute
or two.

### A try setup from before the shopping list

One started before the shopping list was added has neither the app nor
the login service's settings for it. Start again from nothing (this
removes what you made in the trial):

```sh
docker compose down -v
docker compose up -d --wait
```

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

## Walkthrough: the family shopping list

The [Family Shopping](../../examples/shopping-list/README.md) app on both
servers: Alice uses the app that talks to Alpha, Bob the one that talks
to Beta. Do steps 1 and 2 of the walkthrough above first, so that Beta
has joined and Alice is logged in on both servers.

1. **Make the Shopping database.** The app looks for a database called
   exactly `Shopping`. On Alpha, as Alice, open **Invitations** and
   invite `bob@example.com` and `carol@example.com` (skip anyone already
   invited). Open **Databases**, make a **New database** called
   `Shopping`, and on its **Access** tab add Bob, ticking **Creator**,
   **Writer** and **Reader**, and Carol, ticking **Reader** only. Save.
   On its **Replicas** tab, choose Beta under **Add to server** and
   **Add**: Beta makes its replica at its next sync, within a minute.
2. **List the apps.** A server takes calls from an app on another address
   only once a server admin lists it. On Alpha, open **Settings**, and
   under **Apps on other addresses** choose **Add an app**, enter
   `http://localhost:18082`, and **Save settings**. On Beta
   (<http://127.0.0.1:18081>), do the same with `http://127.0.0.1:18083`.
   Each server lists only the app that talks to it: the browser sends a
   server's login to an app on the same site only, and `localhost` and
   `127.0.0.1` are different sites.
3. **Alice on Alpha.** Open <http://localhost:18082>. You are signed in
   as Alice already: the app uses Alpha's login, from the same browser.
   Choose **New list**, call it Weekly shop, and add Milk.
4. **Bob on Beta.** In a private window, open <http://127.0.0.1:18083>,
   **Sign in** as `bob`. If Beta says Bob hasn't been invited, his
   invitation hasn't reached Beta yet: it does at the next sync, within a
   minute. Open <http://127.0.0.1:18083> again and sign in. The list is
   there once Beta has synced; if it isn't yet, wait a moment or choose
   **Refresh**.
5. **Add at the same time.** Alice adds Bread while Bob adds Apples. Both
   are kept, and each shows on the other's list.
6. **Tick, edit, clear the cart.** Bob ticks Apples: it moves to In the
   cart. Alice chooses **Edit** next to Bread, writes "Wholemeal" as the
   note, and saves. Once Bob's tick shows on Alice's list, Alice ticks
   Milk and chooses **Clear the cart**, and **Remove**: everything in her
   cart, Apples and Milk, is deleted from the list, and goes from Bob's
   too.
7. **Someone who may only read.** In Bob's private window, choose **Sign
   out** (the login service asks whether to log out: say yes), then
   **Sign in** as `carol`. Carol sees every list and item with their
   ticks, and nothing that would change them: no Add, no New list, no
   Clear the cart, no Edit.

**How long a change takes to reach the other person.** The servers sync
once a minute (**Sync every** on the Settings page), and a list open in the
app checks for changes every 30 seconds, when the tab comes back into
view, and when you choose **Refresh**. So a change on one server shows on
the other person's open list within about a minute and a half, often
sooner: a minute is usual. **Sync now** on Beta's **Servers** page (Beta
runs the link to Alpha) sends it at once; then **Refresh**.

Signing out of the app goes through the login service and comes back to
the app.

## Clean up

```sh
docker compose down -v
```

This removes the five containers and the trial's own volumes
(`try-alpha-data`, `try-alpha-backups`, `try-beta-data`,
`try-beta-backups`), and nothing else. Keycloak keeps nothing outside its
container. A real setup's volumes (`cromdb-data`, `cromdb-backups`) are
never touched. The app's image stays, for a quicker next start;
`docker image rm cromdb-try-shopping` removes it.

## Other ports

Each address is the same for your browser and for the servers, so a port
appears in more than one place. To use other ports, change every
`18080`, `18081` or `18180` in `compose.yaml` (each port appears in
`ports`, in `--listen` and the health check, and in the URLs) and in
`realm/cromdb-try-realm.json` (the redirect URIs), then start again from
nothing with `docker compose down -v` and `docker compose up -d --wait`.
The app's ports, `18082` and `18083`, appear only in `compose.yaml`'s
`ports`; change them there, and list the new addresses in step 2 of the
shopping list walkthrough.

## How it works

The two servers share Keycloak's network, so `localhost` and `127.0.0.1`
mean the same place inside them as in your browser: the login provider
has one address everyone uses, with no host names to set up. The two
containers of the shopping list app are on a network of their own: they
only serve the app's files, and the browser does the calling. The ports are published on this machine's own address only, so
nothing here can be reached from the network.

## A real setup

The [Docker guide](../README.md) sets up a server for real use: HTTPS,
your own login provider, backups and upgrades, and
[Running two or more servers](../README.md#running-two-or-more-servers).
