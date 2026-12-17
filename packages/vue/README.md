# @cromdb/vue

> **Status: 0.x, early but functional.**
>
> What works: Vue 3 composables for an app that uses a CromDB Server: the
> person signed in and a session that ends, the databases, people's names,
> lists of documents in pages, editing and making documents (with the case
> where someone else saved first), unsaved work kept in the tab across a
> refresh or a new sign-in, a warning before leaving a page with unsaved
> work, and resolving a document's conflict. They run on
> [`@cromdb/client`](https://github.com/skaife/cromdb/blob/main/packages/client/README.md).
>
> Not yet: components; API tokens, so an app on another site can't sign
> in; and server-side rendering (Nuxt).
>
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.

## Install

```sh
npm install @cromdb/vue vue
```

Vue 3.5 or later. `@cromdb/client` comes with it. The composables are
logic only, with no markup: an app draws what it likes with them. They
need a CromDB Server: 0.7.0 or later for an app on another address, and
for `logout(returnTo)` to come back to a path; with 0.6.0, an app served
from the server's own address works, but `logout()` always ends at the
server's home page.

## Setup

```ts
import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import App from "./App.vue";

createApp(App).use(createCromDB()).mount("#app");
```

`createCromDB(options)` takes `baseUrl` (default: the page's own origin)
and `retryFor` (milliseconds to keep trying a call the server answers with
a temporary 503, default 30 000), as the client does, and `drafts`
(default true; false keeps no unsaved work in the tab, see
[Unsaved work kept in the tab](#unsaved-work-kept-in-the-tab)). The app is served
from the server's own address (see
[Serving an app beside the server](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#serving-an-app-beside-the-server)),
or from another address of the same site that the server lists, with
`baseUrl` set to the server's address (see
[Running an app on another address](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#running-an-app-on-another-address);
a Vite dev server on `localhost:5173` calling CromDB on `localhost:8080`
works once `http://localhost:5173` is listed).

The composables find the app's client themselves. Call them in a
component's `setup` (or in `app.runWithContext`). Where they take a
database, document ID or filter, it may be a value, a ref or a getter, and
they follow it as it changes. Each returns an object of refs and functions
to destructure. A component's requests stop when it goes.

`useCromDBClient()` gives the app's client, for anything else.

## useSession()

```ts
const { person, signedIn, sessionEnded, crossSite, login, logout } = useSession();
```

The person signed in (`person`, null if no one is), asked once for the
whole app. `sessionEnded` turns true when the person was signed in and a
call is then refused because the session ended (a 401); `person` stays as
it was. Someone who never signed in is just not `signedIn`. While the
session has ended, coming back to the tab asks again, so signing in in
another tab brings this one back. `login(returnTo?)` and
`logout(returnTo?)` leave the page: `login()` keeps the tab's drafts for
the way back, and `logout()` removes every draft in the tab first.
`login()` comes back to `returnTo` (default: the current page);
`logout()` comes back to it when given, which needs the login service set
up for it (see the client's README). An app on another address comes back
to the current page after `logout()` too. Also `loading`, `error` and `recheck()`.

`crossSite` turns true when the server answers `CROSS_SITE`: the app is on
another site than the server, so the browser doesn't send it the session
cookie, and signing in can't help. It isn't a session that ended. Say so
instead of offering to sign in:

```vue
<p v-if="crossSite">This app can't reach CromDB from where it is served.</p>
<button v-else-if="!signedIn" @click="login()">Sign in</button>
```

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

## useDocument(databaseId, documentId, options?)

```ts
const { draft, save, dirty, stale, restore, changedElsewhere, unsavedWork } =
  useDocument<Address>("addresses", () => props.id, { computed: ["/zip"] });

// The zip follows the city: a watch on the draft, as for any computed field.
watch(() => draft.value?.city, (city) => {
  if (draft.value !== null && city !== undefined) draft.value.zip = zipFor(city);
});
```

```html
<input v-if="draft" v-model="draft.city" />
<button :disabled="!dirty" @click="save">Save</button>
```

`draft` is the working copy of the document's content, and `readers` and
`writers` of its lists: edits change only them until `save()`. `document`
is the document as last loaded or saved; `dirty` says whether the draft
differs from it. `discard()` puts the draft back, `reload()` loads the
document again, `remove()` deletes it. Also `loading`, `saving`, `error`,
`access` and `inConflict` (a conflict between servers; see `useConflict`).

The same document used in several components of an app has one state, so
a form and its parts see the same draft. The first user's options for the
background check count; `computed` and `noRestore` of every user count.

Fields are named by JSON Pointer into content (`"/city"`,
`"/address/city"`), plus `"readers"` and `"writers"`. A list, a `Date` or
a single value is one field; objects are compared field by field.

### Someone else saved first

When the document was saved by someone else after it was loaded, `save()`
returns false, their version (theirs) is loaded into the draft, and
`stale` holds:

- `mine`: the person's unsaved version, read-only, and `base`, the version
  they started from;
- `theirs`: the version now in the draft;
- `changes`: each field the person changed, with its `base`, `mine` and
  `theirs` values, where it is (`presence`: `both`, `mineOnly`,
  `theirsOnly`, or `baseOnly` when neither has it now), and whether theirs
  already has the person's value (`sameAsTheirs`);
- `pending`: the changes still to look at.

The person puts their value back field by field with `restore(field)`.
Nothing is merged for them, and there is no "restore all": fields depend
on each other, and only a person can judge. `restore()` changes the draft
as typing would, so the app's watches run and computed fields follow.
`mine` is there for apps that want to merge in their own code. Saving
again ends the state; if someone saved yet again, the draft at that moment
becomes the new `mine`. `discard()` or `dismiss()` also end it.

Only fields the person changed themselves count in `pending`, not fields
the app computed from them. The composable can't tell those apart alone:
list the computed fields in `computed`, or call `markEdited(field)` when
the person types in a field (then only marked fields count). Fields
listed in `noRestore` can't be put back. Every changed field is in
`changes` either way, with `edited` saying whether it counts, for custom
code.

If the document was deleted, or the person can no longer read it,
`stale.reason` is `gone`: the draft keeps the person's version, `save()`
refuses (error `GONE`), and `saveAsNew()` makes a new document of it
when `stale.canSaveAsNew` is true. The new document goes under the old
one's parent (none if it was top-level); `saveAsNew({ parentId })` chooses
another, and `saveAsNew({ parentId: null })` makes it top-level. If the
parent can't be read either, the error is `PARENT_GONE` (the server's
error is its `cause`) and the draft stays. What happens then is the app's
choice: ask the person, or save top-level or under another parent by its
own rules:

```ts
if (error.value?.code === "PARENT_GONE") await saveAsNew({ parentId: null });
```

A deleted document is never brought back under its old ID.

`unsavedWork` is true while the draft has changes, or `stale` has changes
still to look at: what a router's leave guard needs.

### Changed elsewhere

While a document is open, its version is checked every 60 seconds while
the tab is in view (`checkEvery`, seconds, or false), and when the tab
comes back (`checkOnFocus`, default true). `changedElsewhere` turns to
`changed` or `gone`; the draft isn't touched. With `reloadWhenClean:
true`, a newer version is loaded when the draft has no changes. The check
stops while the session has ended.

### Unsaved work kept in the tab

Unsaved work is kept in the tab's own storage (`sessionStorage`): 300 ms
after the last change, and at once when the tab is hidden or the page is
left, and when a call finds the session ended. Opened again, after a
refresh or on the way back from signing in, the document gets its draft
back and `draftRestored` turns true, for the app to say "Unsaved changes
restored". If someone saved the document meanwhile, the "someone else
saved first" state starts at once; if it was deleted, `stale.reason` is
`gone` and `saveAsNew()` still keeps the old parent.

Each tab keeps its own drafts, so tabs can't overwrite each other's. A
draft belongs to the person signed in: when a different person signs in
in the tab, everyone else's drafts are removed, never shown. A save,
`discard()`, `remove()` and `logout()` remove a draft; a session that ends
doesn't. A draft is also kept after the last component using the document
goes, so call `discard()` when the person chooses to leave without
saving.

A draft too big for the tab's storage (or over 2 MiB) is kept without the
version it was edited on (changes are then compared with theirs alone); if
it still doesn't fit, nothing is kept and `draftKept` turns false, for the
app to say so. Where the tab has no storage, `draftKept` is false and
everything else works. `draft: false` keeps none for one document.

While there is unsaved work, leaving the page (closing the tab, a reload,
another site) asks first, unless `warnOnUnload: false`. Leaving through
`login()` doesn't ask when the draft is kept, nor through `logout()`. A
form with `draft: false` loses its work on the way to sign in: for it,
have the person sign in in another tab; coming back to this one picks the
new session up, the draft as it was.

## useNewDocument(databaseId, options?)

```ts
const { draft, save, dirty, created } = useNewDocument<Address>("addresses", {
  initial: () => ({ city: "", zip: "" }),
});
```

A draft for a document not made yet. `save()` makes it (with `parentId`,
`readers` and `writers` from the options) and returns it, or null with
`error` when refused; the draft then starts again. Unsaved work is kept
in the tab as for `useDocument`, named by `draftKey` (default: the
`parentId`), so a page with two new documents in one database gives each
its own `draftKey`. Also `draftRestored`, `draftKept`, and the `draft`
and `warnOnUnload` options.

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

`npm run test:browser` runs the browser tests (Playwright, Chromium and
Firefox) after `npm run build` at the root. They build a small address
book on the composables (`e2e/app`, never published), serve it with
`vite preview` beside a real server with a fake login service, and use it
as two people at once: someone else saving first, a document deleted
under someone editing it, a refresh, a session that ends mid-edit, and a
server that holds a save until it has synced with another. Then the same
app on another address than the server (`playwright.origins.config.ts`),
over http and over https: signing in and out, saving, someone saving
first, a server that is still joining, and what must fail (an address
that isn't listed, an app on another site, an address taken off the
list). The browsers are told the test's host names (`*.cromdb.localhost`,
`other.localhost`) directly, so no hosts file is needed. The app is also
a short example of the composables in use. Set `CROMDB_SCREENS` to a
folder to save screenshots of the main moments.
