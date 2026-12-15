# @cromdb/client

> **Status: 0.x, early but functional; not yet published.**
>
> What works: a typed client for CromDB Server's HTTP API that an app in
> the browser can use with any framework. It reads, makes, saves and
> deletes documents, finds them in pages, reads and resolves conflicts,
> looks up people's names, and signs people in and out, with datetimes as
> `Date` both ways and the server's errors as one typed error.
>
> Not yet: API tokens (the client uses the person's session cookie, so the
> app must be served from the server's own address), calls from another
> origin (CORS), signing in outside a browser, and server-side
> rendering.
>
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.

For Vue, [`@cromdb/vue`](../vue/README.md) builds live, component-bound
state on this client.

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

- `baseUrl`: where the server is. Default: the page's own origin.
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
| `loginUrl(returnTo?)`, `login(returnTo?)` | Signs in, then comes back to `returnTo`, a path on this origin (default: the current page). |
| `logout()` | Ends the session. Both leave the page. |
| `onSessionEnded(listener)` | Called on any 401. Returns a function that stops it. |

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
followed a change that was made.

While a server syncs after a start (`SYNC_PENDING`), a restore holds a
database (`DATABASE_RESTORING`) or the server is joining a deployment
(`JOINING`), it answers 503 with `Retry-After`. The client waits that long
(at least 1 second, at most 10) and tries again, for up to `retryFor` in
all, then throws the last error. The server refuses these before changing
anything, so trying again never makes a change twice.

### Signing in and out

The client sends the person's session cookie, so the app must be served
from the server's own address, its public URL. `login()` leaves the page
for the login service and comes back to it signed in. `logout()` posts a
form, since the server answers with the login service's own logout page.

A 401 means the person isn't signed in, or the session ended. The client
tells every `onSessionEnded` listener, then throws.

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
the limits the [Docker guide](../../docker/README.md#behind-a-proxy) gives
for `/api/v0/peer/` when servers sync.

### While developing

With Vite, send `/api` and `/auth` on to a server, and make that server's
public URL the Vite address, since the server accepts changes only from
pages at its public URL, and the login service returns there:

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
