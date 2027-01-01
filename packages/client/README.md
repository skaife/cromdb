# @cromdb/client

> **Status: 0.x, early but functional.**
>
> What works: a typed client for CromDB Server's HTTP API that an app in
> the browser can use with any framework. It reads, makes, saves and
> deletes documents, finds them in pages, reads and resolves conflicts,
> looks up people's names, and signs people in and out, with datetimes as
> `Date` both ways and the server's errors as one typed error. The app is
> served from the server's own address, or from another address of the
> same site that the server lists.
>
> Not yet: API tokens (the client uses the person's session cookie, so an
> app on another site can't sign in), signing in outside a browser, and
> server-side rendering.
>
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.

For Vue, [`@cromdb/vue`](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md) builds live, component-bound
state on this client.

This README covers the client. It leans on:

- [The Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md):
  running CromDB Server and its login service.
- [The server's README](https://github.com/skaife/cromdb/blob/main/packages/server/README.md):
  the API itself, and what listing an app on another address means.
- [Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md):
  a notes app in Vue, step by step, from a running server.

## Install

```sh
npm install @cromdb/client
```

It needs a CromDB Server: 0.7.0 or later for an app on another address,
and for `logout(returnTo)` to come back to a path. With 0.6.0, an app
served from the server's own address works, but `logout()` always ends at
the server's home page.

### Client and server versions

Documents, finding, conflicts, databases, people's names and signing in
work across these versions, so a client and a server can be updated in
either order. What differs is the part of the API that is about replicas and
backups, which few apps use:

| Client | Server | Works |
| --- | --- | --- |
| 0.2.0 | 0.8.0 or later | Everything. |
| 0.2.0 | 0.7.0 and 0.7.1 | Everything but what Server 0.8.0 renamed or added. `call("getNewReplica")` is refused (404). `newReplica`, `thisReplica`, `ofThisReplica`, a database's `backups` and `oldFile` are missing from answers, though the types have them. |
| 0.1.0 | 0.8.0 and 0.8.1 | Everything but the old names: `call("getNewCopy")` is refused (404), and `newCopy`, `thisCopy`, `ofThisCopy` and `copies` are missing from answers. |

The [changelog](https://github.com/skaife/cromdb/blob/main/packages/client/CHANGELOG.md)
lists every old name with its new one.

## Use

```ts
import { createClient, CromDBError } from "@cromdb/client";

interface Order {
  customer: string;
  status: "open" | "shipped";
  due: Date;
}

const client = createClient();

// The database's ID, from its Settings tab in the admin UI: not its name.
const ORDERS = "0b5c3a1e-7f2d-4c8e-9a61-2d4f8e3b9c07";

const order = await client.getDocument<Order>(ORDERS, "abc");
order.content.due.getFullYear(); // a Date

try {
  await client.saveDocument(ORDERS, order.id, order.version, {
    content: { ...order.content, status: "shipped" },
  });
} catch (error) {
  if (error instanceof CromDBError && error.code === "STALE_VERSION") {
    // Someone else saved first: read the document again.
  }
}
```

`createClient(options)` takes:

- `baseUrl`: where the server is. Default: the page's own origin. For a
  server on another address, see
  [Running an app on another address](#running-an-app-on-another-address).
- `retryFor`: milliseconds to keep trying a call the server answers with a
  temporary 503 (below). Default 30 000; 0 tries once.
- `fetch`: the fetch to use, for tests. Default: the global one.

Every call takes an optional last argument `{ signal }`, an `AbortSignal`
that stops it.

| Call | What |
| --- | --- |
| `getMe()` | The person signed in. 401 when no one is. |
| `getServerName()` | The server's name. Works before signing in. |
| `getDatabases()` | `{ databases, unavailable }`: the databases this person can see. |
| `getDatabase(db)` | One database, with this person's access to it. |
| `getDocument(db, id)` | A document. Its `version` is what a save or delete needs. |
| `createDocument(db, { content, readers?, writers?, parentId? })` | A new document. |
| `saveDocument(db, id, version, { content, readers?, writers? })` | Saves over `version`. `{ document, editedThroughConflict }`. |
| `deleteDocument(db, id, version)` | Deletes `version`. |
| `find(db, filter?, { limit?, after? })` | One page, oldest first: `{ documents, next }`. Give `next` as `after` for the next page. |
| `findAll(db, filter?, { pageSize? })` | Every match, for `for await`, a page at a time. |
| `getConflict(db, id)` | The versions of a document in conflict, and the conflict's `version`. |
| `resolveConflict(db, id, conflictVersion, resolution)` | `{ chooseId }`, `{ content, readers?, writers? }` or `{ delete: true }`. |
| `getPersonCards(ids)` | A `Map` of person ID to display name (`null` when a person has none yet). Asks 100 at a time. |
| `call(operationId, input)` | Any other operation of the API, typed from its route table: `{ status, data, version }`. |
| `loginUrl(returnTo?)`, `login(returnTo?)` | Signs in, then comes back to `returnTo` (default: the current page). |
| `logout(returnTo?)` | Ends the session, then comes back to `returnTo` if given. Both leave the page. |
| `onSessionEnded(listener)` | Called on any 401 but `CROSS_SITE`. Returns a function that stops it. |

### Databases by ID

Every call that takes a database (`db` above) takes its ID, a UUID such as
`0b5c3a1e-7f2d-4c8e-9a61-2d4f8e3b9c07`, never its name. Given a name, the
server answers `NOT_FOUND`: "There is no database Notes that you can see.
Databases are addressed by ID, not by name". Anyone who can see a
database finds its ID in the admin UI: open the database, then its
Settings tab, Database ID, Copy. To pick one by name as the app runs:

```ts
const { databases } = await client.getDatabases();
const notes = databases.find((database) => database.name === "Notes");
if (notes !== undefined) await client.find(notes.databaseId);
```

Two databases may have the same name, and a database can be renamed; its
ID never changes.

### What the calls return

`getMe()` returns a `Me`, and `getDatabases()` a list of `Database`:

```ts
interface Me {
  personId: string;
  displayName: string | null; // from the login service; null when it gave none
  email: string;
  serverAdmin: boolean;
  serverName: string; // the server's name, for a page header
}

interface Database {
  databaseId: string; // what every call takes
  name: string; // this server's name for it
  createdAt: string; // an ISO datetime
  createdBy: string; // a person ID
  access: { visible: boolean; read: boolean; write: boolean; create: boolean; admin: boolean };
  state: "ok" | "stale" | "backup" | "rewound" | "retired"; // anything but ok takes no changes
  // Also home, syncPending, otherHolders and newReplica, about this server's
  // replica and the deployment's other servers, which the admin UI shows.
}
```

`getDatabases()` also returns `unavailable`: for server admins, the
databases the server couldn't open (`{ databaseId, name, reason }`); empty
for everyone else. A document (`StoredDocument<T>`) has `id`, `parentId`
(its own `id` when it is top-level), `version`, `deleted`, `content` (your
`T`), `fieldTypes`, `readers`, `writers`, `createdAt`, `createdBy`,
`updatedAt`, `updatedBy`, `updatedOn` (the replica it was last changed
on), `inConflict` and `access` (`{ read, update, delete }`). The datetimes
outside `content` are ISO strings. Every exported type is in
`dist/index.d.ts`.

### Filters

A filter is `{ parentId?, topLevel?, orphaned?, inConflict?, where? }`.
`where` names top-level fields of content and the values they must equal.
Every entry must hold:

```ts
await client.find<Order>(db, { where: { status: "open" } });
await client.find<Order>(db, { where: { urgent: true, items: 3 } });
await client.find<Order>(db, { where: { due: new Date("2026-12-24T00:00:00Z") } });
await client.find<Order>(db, { where: { note: null } });
```

A value is a string, a finite number, a boolean, null or a `Date`, and
matches only the same type: `3` doesn't match `"3"`. A `Date` matches a
datetime field at the same instant (the client sends the server
`whereTypes` saying so), and a string never matches a datetime field.
`null` matches a field that is there and null, not a missing one. Only
top-level fields count, compared whole: no nested fields, lists or
objects, and no ranges, "not" or "contains". For anything more, find a
wider set and filter it in the app. `parentId` finds a document's
children, `orphaned` the children whose parent is gone.

### Datetimes

The server keeps a datetime as an ISO string and names it in the
document's `fieldTypes`. The client turns each into a `Date` when it reads,
and turns every `Date` in content (nested, or in a list) into a datetime
when it writes, so `fieldTypes` is made afresh on each write. Content must
be what JSON holds, plus `Date`: plain objects, lists, strings, finite
numbers, booleans and null. Anything else is refused before sending.

### Errors

Every refusal throws `CromDBError`, with the server's `status`, `code`
(such as `NOT_FOUND`, `ACCESS_DENIED`, `STALE_VERSION`, `UNAUTHENTICATED`),
`message` and `details`. With no answer at all, `status` is 0 and `code` is
`NETWORK`; the call isn't tried again, since a lost answer may have
followed a change that was made. An app on another site gets `CROSS_SITE`
(status 401; see
[Running an app on another address](#running-an-app-on-another-address)).

While a server syncs after a start (`SYNC_PENDING`), a restore holds a
database (`DATABASE_RESTORING`) or the server is joining a deployment
(`JOINING`), it answers 503 with `Retry-After`. The client waits that long
(at least 1 second, at most 10) and tries again, for up to `retryFor` in
all, then throws the last error. The server refuses these before changing
anything, so trying again never makes a change twice.

### Signing in and out

The client sends the person's session cookie, so the app is served from
the server's own address, its public URL, or from another address of the
same site that the server lists. `login()` leaves the page for the login
service and comes back to it signed in. `logout()` posts a form, since the
server answers with the login service's own logout page, and ends at the
server's home page. `logout(returnTo)` comes back to `returnTo`, a path,
instead: for an app served under a path, such as `/orders/`. That needs
`<public URL>/auth/logged-out` registered at the login service as a
post-logout redirect URI, beside `<public URL>/` (in Keycloak, the
client's Valid post logout redirect URIs). A plain `logout()` needs
nothing more.

A 401 means the person isn't signed in, or the session ended. The client
tells every `onSessionEnded` listener, then throws. `CROSS_SITE` is the
one 401 it doesn't tell them of, as signing in again can't help.

## Running an app on another address

An app can be served by another server and still call CromDB from the
person's browser, with the person's session, when the two are on the same
site: the same scheme and the same registrable domain, for example the app
at `https://app.home.example.org` and CromDB at
`https://db.home.example.org`. The same host on another port is the same
site too: `http://192.168.1.20:5173` and `http://192.168.1.20:8080` are
one site. A different IP address is a different site, even for the same
machine.

1. Give the client the server's address:

   ```ts
   const client = createClient({ baseUrl: "https://db.home.example.org" });
   ```

2. A server admin lists the app's origin in the server's `allowedOrigins`:
   on the admin UI's Settings page, under Apps on other addresses, or with
   `cromdb-server config set allowedOrigins "https://app.home.example.org"`.
   Each is exact: scheme, host and port, no path. With two or more servers,
   list the app on each server it calls.

3. Register `<public URL>/auth/logged-out` at the login service as a
   post-logout redirect URI, beside `<public URL>/`. In Keycloak it goes in
   the client's Valid post logout redirect URIs.

When the server's origin isn't the page's, the client sends the session
cookie with every call (`credentials: "include"`); on the server's own
origin it sends it to that origin only. `loginUrl()` and `login()` send
the page's full address as `returnTo`, and a path given is made a full
address against the page, so the person comes back to the app signed in.
`logout(returnTo?)` sends `returnTo` too (default: the current page): the
server ends the session, goes through the login service's logout, and
comes back to the app by `/auth/logged-out`.

The browser sends CromDB's cookie only to an app on the same site. From
another site every call is refused with `CROSS_SITE` (status 401). That
isn't a session that ended: signing in again comes back to the same
answer, so `onSessionEnded` isn't told. Tell the person the app can't use
CromDB from where it is served. Apps on other sites need API tokens, which
come later.

Listing an origin lets every script on it act as the person signed in to
CromDB. Read
[Apps on other addresses](https://github.com/skaife/cromdb/blob/main/packages/server/README.md#apps-on-other-addresses) in
the server's README before listing one.

### While developing on another port

A Vite dev server on `http://localhost:5173` calling CromDB on
`http://localhost:8080` works once the dev address is listed, with no
proxy, and the server's public URL stays `http://localhost:8080`:

```ts
const client = createClient({ baseUrl: "http://localhost:8080" });
```

```sh
cromdb-server config set allowedOrigins "http://localhost:5173"
```

Use the same name for both: `localhost` and `127.0.0.1` are different
sites, so the cookie isn't sent from one to the other.

## Serving an app beside the server

The server serves its admin UI at `/`, and every path it doesn't know
returns the admin UI's page. So put a reverse proxy in front: the app
under a path of its own, everything else to the server. The server's
public URL is the proxy's address. In nginx:

```nginx
server {
    server_name db1.example.com;

    location /orders/ {
        proxy_pass http://127.0.0.1:5000;   # the app
    }

    location / {
        proxy_pass http://127.0.0.1:8080;   # CromDB Server
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

In Caddy:

```
db1.example.com {
    handle /orders/* {
        reverse_proxy 127.0.0.1:5000
    }
    reverse_proxy 127.0.0.1:8080
}
```

Build the app to live under its path (in Vite, `base: "/orders/"`). Keep
the limits the [Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md#behind-a-proxy) gives
for `/api/v0/peer/` when servers sync.

### While developing, through a proxy

Listing the dev server's address is simpler: see
[While developing on another port](#while-developing-on-another-port).
To serve the app from the server's own address instead, with Vite send
`/api` and `/auth` on to a server, and make that server's public URL the
Vite address, since the server accepts changes only from pages at its
public URL and the origins it lists, and the login service returns there:

```ts
// vite.config.ts
export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/auth": "http://127.0.0.1:8080",
    },
  },
});
```

The login service must also accept `http://localhost:5173/auth/callback`
and `http://localhost:5173/` as the client's redirect URIs. Use a server
for development only: one server has one public URL.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| `NETWORK`: "The server can't be reached: Failed to fetch" (Firefox: "NetworkError when attempting to fetch resource", Safari: "Load failed"), with a CORS error in the browser's console | The app's address isn't in the server's `allowedOrigins`, or isn't exactly as listed (`localhost` and `127.0.0.1` differ, and so do ports and `http`/`https`). Or the server is down. | List the address exactly as the browser's address bar shows it (see [Running an app on another address](#running-an-app-on-another-address)). |
| 401 `CROSS_SITE` | The app is on another site than the server: another domain, a different IP address, or `http` next to `https`. The same host on another port is the same site. | Serve the app and the server on one site, such as `app.example.org` and `db.example.org`, with the same scheme. Apps on other sites need API tokens, which come later. |
| 404 `NOT_FOUND`: "There is no database X that you can see" | X is a name, not the ID. Or the person has no access to it, or this server doesn't hold it. | Use the ID (see [Databases by ID](#databases-by-id)). A database admin gives access in its Access tab. |
| 401 `UNAUTHENTICATED` | Not signed in, or the session ended. | `login()`. |
| 403 `BAD_ORIGIN` on a change | The change came from a page that is neither the server's public URL nor a listed app, such as an app behind a proxy whose address isn't the public URL. Reads work. | List the app's address, or make the proxy's address the server's public URL. |
| 503 `SYNC_PENDING`, `DATABASE_RESTORING` or `JOINING`, after `retryFor` | The server is waiting to sync the database after a start, restoring it, or joining a deployment. The client tries again for `retryFor` (30 seconds) first. | Wait and try again. If it lasts, a server admin looks at the server's log. |

## Development

The client's types are generated from the server's route table into
`src/schema.ts` (the operations between servers left out). After changing
a route, build, then run `npm run gen:api -w @cromdb/client`; a test fails
while the file is out of date. The admin UI uses the same generator for its
own types.

`node scripts/check-package.mjs` packs the package, installs it into a new
project and uses it there.
