# @cromdb/vue

> **Status: 0.x, early but functional; not yet published.**
>
> What works: Vue 3 composables for an app that uses a CromDB Server: the
> person signed in and a session that ends, the databases, people's names,
> lists of documents in pages, and resolving a document's conflict. They
> run on [`@cromdb/client`](../client/README.md).
>
> Not yet: editing a document (`useDocument`, `useNewDocument`, with
> unsaved work kept across a refresh) is planned next, then components.
> Server-side rendering (Nuxt) isn't supported.
>
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.

Vue 3.5 or later. The composables are logic only, with no markup: an app
draws what it likes with them.

## Setup

```ts
import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import App from "./App.vue";

createApp(App).use(createCromDB()).mount("#app");
```

`createCromDB(options)` takes `baseUrl` (default: the page's own origin)
and `retryFor` (milliseconds to keep trying a call the server answers with
a temporary 503, default 30 000), as the client does. The app is served
from the server's own address; see
[Serving an app beside the server](../client/README.md#serving-an-app-beside-the-server).

The composables find the app's client themselves. Call them in a
component's `setup` (or in `app.runWithContext`). Where they take a
database, document ID or filter, it may be a value, a ref or a getter, and
they follow it as it changes. Each returns an object of refs and functions
to destructure. A component's requests stop when it goes.

`useCromDBClient()` gives the app's client, for anything else.

## useSession()

```ts
const { person, signedIn, sessionEnded, login, logout } = useSession();
```

The person signed in (`person`, null if no one is), asked once for the
whole app. `sessionEnded` turns true when the person was signed in and a
call is then refused because the session ended (a 401); `person` stays as
it was. Someone who never signed in is just not `signedIn`. While the
session has ended, coming back to the tab asks again, so signing in in
another tab brings this one back. `login(returnTo?)` and `logout()` leave
the page. Also `loading`, `error` and `recheck()`.

## useDatabases()

```ts
const { databases, unavailable, loading, error, refresh } = useDatabases();
```

## usePersonName(personId)

```ts
const { name, known, isYou } = usePersonName(() => document.value?.updatedBy);
```

`name` is the person's display name, or null while unknown or when they
have none yet. Every ID asked for in one tick goes in one call, and names
are kept for the app. An ID the server doesn't know yet, or a person with
no display name yet, is asked again after 60 seconds while it is shown, 3
times, so a name that catches up appears by itself. How to show an unknown
person, or "you", is up to the app.

## useFind(databaseId, filter?, options?)

```ts
const status = ref("open");
const filter = computed(() => ({ where: { status: status.value } }));
const { documents, page, hasNext, hasPrevious, next, previous, refresh, selected } =
  useFind<Order>("orders", filter, { limit: 25 });
```

One page of the documents that match, oldest first. `next()` and
`previous()` move between pages; each page's place is remembered, so going
back shows the same page. A list asks again only when the app calls
`refresh()`, unless `refreshOnFocus: true` (when the tab comes back into
view) or `refreshEvery: seconds` (while the tab is in view) say otherwise.
A refresh keeps the page, the filter and `selected`, a `Set` of IDs the app
manages. A different database or filter goes back to page 1 and clears
`selected`; an equal filter is the same filter. Also `loading` and `error`.

## useConflict(databaseId, documentId)

```ts
const { conflict, chooseVersion, resolveWith, resolveByDeleting, error } = useConflict("orders", id);
```

The versions of a document in conflict (copies changed on two servers
before they synced). Resolve by keeping one version (`chooseVersion(id)`),
with new content (`resolveWith({ content, readers?, writers? })`), or by
deleting the document (`resolveByDeleting()`). Each returns true when
resolved. If the conflict changed meanwhile, it is read again and `error`
has code `STALE_VERSION`, so the person can look again. For a document
that isn't in conflict, `conflict` is null and `error` has code
`NOT_FOUND`.

## Development

`npm test` runs the tests against an in-memory stand-in for the server.
`node scripts/check-package.mjs` packs this package and `@cromdb/client`,
installs them with Vue into a new project, and uses them there.
