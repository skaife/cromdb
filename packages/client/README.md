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

## Install

```sh
npm install @cromdb/client
```

It needs a CromDB Server: 0.7.0 or later for an app on another address,
and for `logout(returnTo)` to come back to a path. With 0.6.0, an app
served from the server's own address works, but `logout()` always ends at
the server's home page.

## Use

```ts
import { createClient, CromDBError } from "@cromdb/client";

interface Order {
  customer: string;
  status: "open" | "shipped";
  due: Date;
}

const client = createClient();

const order = await client.getDocument<Order>("orders", "abc");
order.content.due.getFullYear(); // a Date

try {
  await client.saveDocument("orders", order.id, order.version, {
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

A filter is `{ parentId?, topLevel?, orphaned?, inConflict?, where? }`.
`where` names top-level fields that must equal its values; a `Date` there
matches a datetime field at the same instant.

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
`https://db.home.example.org`. Another port on the same host is the same
site too.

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

## Development

The client's types are generated from the server's route table into
`src/schema.ts` (the operations between servers left out). After changing
a route, build, then run `npm run gen:api -w @cromdb/client`; a test fails
while the file is out of date. The admin UI uses the same generator for its
own copy.

`node scripts/check-package.mjs` packs the package, installs it into a new
project and uses it there.
