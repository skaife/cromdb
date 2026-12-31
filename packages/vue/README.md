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
> Since 0.2.0, components on them too: forms, fields, lists, tables, the
> conflict resolver and themes, described in
> [the components guide](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/components.md).
>
> Not yet: API tokens, so an app on another site can't sign in; and
> server-side rendering (Nuxt).
>
> Don't rely on CromDB for data you can't afford to lose. The API may
> change before 1.0.

This README covers the composables. It leans on:

- [The components](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/components.md):
  forms, fields, lists and tables on the composables, since 0.2.0,
  with a family shopping list as the worked example.

- [Your first app](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md):
  a notes app, step by step, from a running server.
- [@cromdb/client's README](https://github.com/skaife/cromdb/blob/main/packages/client/README.md):
  the client under the composables: errors, datetimes, and apps on another
  address.
- [The Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md):
  running CromDB Server and its login service.

## Install

```sh
npm install @cromdb/vue vue
```

Vue 3.5.2 or later. `@cromdb/client` comes with it. The composables are
logic only, with no markup: an app draws what it likes with them. They
need a CromDB Server: 0.7.0 or later for an app on another address, and
for `logout(returnTo)` to come back to a path; with 0.6.0, an app served
from the server's own address works, but `logout()` always ends at the
server's home page. From 0.4.0, `newReplica` and `oldFile` of a database in
`useDatabases()` need Server 0.8.0; everything else works with 0.7.0 and
0.7.1 too (see
[Client and server versions](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#client-and-server-versions)).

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

## Databases by ID

Every composable that takes a database takes its ID, a UUID such as
`0b5c3a1e-7f2d-4c8e-9a61-2d4f8e3b9c07`, never its name. Given a name, the
server answers `NOT_FOUND`: "There is no database Notes that you can see.
Databases are addressed by ID, not by name". Anyone who can see a
database finds its ID in the admin UI: open the database, then its
Settings tab, Database ID, Copy.

To pick a database by name as the app runs, look it up in
`useDatabases()`:

```ts
const { databases } = useDatabases();
const notes = computed(() => databases.value.find((database) => database.name === "Notes")?.databaseId ?? null);
const { documents } = useFind<Note>(notes);
```

Until the list has loaded, and when no database has that name, `notes` is
null and `useFind` asks for nothing. Two databases may have the same name,
and a database can be renamed; its ID never changes.

## Components

`@cromdb/vue/components`, since 0.2.0, is a set of Vue components on
these composables: `CromForm` with its fields and buttons, `CromList`,
`CromTable`, `CromConflictResolver`, `CromSessionBar` and
`CromPersonName`, styled by `base.css` and a theme. They need Vue 3.5.2 or
later. [The components guide](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/components.md)
covers them, from installing and importing to themes, translation and
accessibility, with
[a family shopping list](https://github.com/skaife/cromdb/tree/main/examples/shopping-list)
as the worked example.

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

`person` is a `Me` (a type of `@cromdb/client`):

```ts
interface Me {
  personId: string;
  displayName: string | null; // from the login service; null when it gave none
  email: string;
  serverAdmin: boolean;
  serverName: string; // the server's name, for a page header
}
```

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

The databases the person can see, asked for when the component starts;
`refresh()` asks again. Each is a `Database` (a type of `@cromdb/client`):

```ts
interface Database {
  databaseId: string; // what every composable takes
  name: string; // this server's name for it
  createdAt: string; // an ISO datetime
  createdBy: string; // a person ID
  access: { visible: boolean; read: boolean; write: boolean; create: boolean; admin: boolean };
  state: "ok" | "stale" | "backup" | "rewound" | "retired"; // anything but ok takes no changes
  // Also home, syncPending, otherHolders and newReplica, about this server's
  // replica and the deployment's other servers, which the admin UI shows.
}
```

`unavailable` is for server admins: databases the server couldn't open,
each `{ databaseId, name, reason }`. It is empty for everyone else.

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

### Filters

`where` names top-level fields of content and the values they must equal.
Every entry must hold:

```ts
useFind<Order>(db, { where: { status: "open" } });
useFind<Order>(db, { where: { urgent: true, items: 3 } });
useFind<Order>(db, { where: { due: new Date("2026-12-24T00:00:00Z") } });
useFind<Order>(db, { where: { note: null } });
```

A value is a string, a finite number, a boolean, null or a `Date`, and
matches only the same type: `3` doesn't match `"3"`. A `Date` matches a
datetime field at the same instant (the client tells the server it is a
datetime), and a string never matches a datetime field. `null` matches a
field that is there and null, not a missing one. Only top-level fields
count, compared whole: no nested fields, lists or objects, and no ranges,
"not" or "contains". For anything more, find a wider set and filter it in
the app.

A filter can follow the app's state, as a computed or a getter:

```ts
const status = ref<"open" | "shipped">("open");
const { documents } = useFind<Order>(db, () => ({ where: { status: status.value } }));
```

The other filters, beside `where`: `parentId` (the children of a
document), `topLevel`, `orphaned` (children whose parent is gone) and
`inConflict`.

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

A null or undefined database or document ID (or `""`) means no document
yet: `draft` and `document` are null, nothing is asked, and `save()`
returns false. So a list and its editor fit in one component, with the ID
in a ref:

```ts
const openId = ref<string | null>(null);
const { documents } = useFind<Note>(db);
const { draft, dirty, save } = useDocument<Note>(db, openId);
```

```html
<li v-for="note in documents" :key="note.id">
  <button @click="openId = note.id">{{ note.content.title }}</button>
</li>
<form v-if="draft" @submit.prevent="save()">
  <input v-model="draft.title" />
  <button :disabled="!dirty">Save</button>
</form>
```

Setting `openId` loads that document; setting it back to null closes it,
and a draft with changes stays kept in the tab. The
[first app tutorial](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md)
builds the whole of this.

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

Right after `save()` returns false, the draft holds theirs and is clean:
`dirty` is false, so a Save button bound to it is disabled until the
person restores a field or types.

Each of `changes` and `pending` is a list of `FieldChange`:

- `field`: where it is, a JSON Pointer such as `/city`;
- `base`, `mine`, `theirs`: its value in each version (undefined where it
  isn't there);
- `presence`: `both`, `mineOnly`, `theirsOnly` or `baseOnly`;
- `edited`: the person changed it, not the app (see `computed` below);
- `restorable`: `restore()` may put it back (not a `noRestore` field);
- `restored`: it was put back;
- `sameAsTheirs`: theirs already has the person's value.

A panel that lists them:

```html
<div v-if="stale?.reason === 'changed'">
  <p>Someone else saved first. Their version is in the form.</p>
  <ul>
    <li v-for="change in stale.pending" :key="change.field">
      {{ change.field }}: yours {{ change.mine }}, theirs {{ change.theirs }}
      <button v-if="change.restorable" @click="restore(change.field)">Restore mine</button>
    </li>
  </ul>
  <button @click="dismiss()">Done</button>
</div>
```

A field put back leaves `pending`. `dismiss()` ends the state and leaves
the draft as it is.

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

### Someone else already made the change

From 0.3.0. When the save is refused because
someone saved first, but every field the person changed already has their
value in that version (two people ticked the same box), nothing is written
and nothing is asked. Their version is loaded into the draft, `save()`
returns true, `stale` stays null, and `alreadyMade` holds:

- `theirs`: the version now in the draft; its `updatedBy` made the change;
- `changes`: the fields the person changed, each the same in theirs.

Other fields theirs changed are simply there. When only some of the
person's fields match, it is the "someone else saved first" state above,
with `pending` holding only the fields that differ. `alreadyMade` is null
again at the next save, load, edit or `dismiss()`. `saveChange()` does the
same for its one field. A draft brought back from the tab whose `base`
couldn't be kept is never taken as already made: there is nothing to tell
the person's changes from theirs. As in `pending`, only fields the person
changed themselves count (see `computed` and `markEdited` above).

```html
<p v-if="alreadyMade" role="status">Someone else already made this change.</p>
```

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

The versions of a document in conflict (changed on two servers
before they synced). Resolve by keeping one version (`chooseVersion(id)`),
with new content (`resolveWith({ content, readers?, writers? })`), or by
deleting the document (`resolveByDeleting()`). Each returns true when
resolved. If the conflict changed meanwhile, it is read again and `error`
has code `STALE_VERSION`, so the person can look again. For a document
that isn't in conflict, `conflict` is null and `error` has code
`NOT_FOUND`.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| `NETWORK`: "The server can't be reached: Failed to fetch" (Firefox: "NetworkError when attempting to fetch resource", Safari: "Load failed"), with a CORS error in the browser's console | The app's address isn't in the server's list of apps, or isn't exactly as listed (`localhost` and `127.0.0.1` differ, and so do ports and `http`/`https`). Or the server is down. | List the address exactly as the browser's address bar shows it: the admin UI's Settings, Apps on other addresses. See [Running an app on another address](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#running-an-app-on-another-address). |
| `crossSite` is true (401 `CROSS_SITE`) | The app is on another site than the server: another domain, a different IP address, or `http` next to `https`. The same host on another port is the same site. | Serve the app and the server on one site, such as `app.example.org` and `db.example.org`, with the same scheme. Apps on other sites need API tokens, which come later. |
| `NOT_FOUND`: "There is no database X that you can see" | X is a name, not the ID. Or the person has no access to it, or this server doesn't hold it. | Use the ID (see [Databases by ID](#databases-by-id)). A database admin gives access in its Access tab. |
| `signedIn` is false, or `sessionEnded` is true (401 `UNAUTHENTICATED`) | Not signed in, or the session ended. | `login()`. |
| 403 `BAD_ORIGIN` on a change | The change came from a page that is neither the server's public URL nor a listed app, such as an app behind a proxy whose address isn't the public URL. Reads work. | List the app's address, or make the proxy's address the server's public URL. |
| 503 `SYNC_PENDING`, `DATABASE_RESTORING` or `JOINING`, after `retryFor` | The server is waiting to sync the database after a start, restoring it, or joining a deployment. The client tries again for `retryFor` (30 seconds) first. | Wait and try again. If it lasts, a server admin looks at the server's log. |

## Development

`npm test` runs the tests against an in-memory stand-in for the server.
`node scripts/check-package.mjs` packs this package and `@cromdb/client`,
installs them with Vue into a new project, and uses them there.

The components (`@cromdb/vue/components`) are `.vue` files in
`src/components`. `npm run build` builds the composables with `tsc`, then
the components with Vite (`vite.components.config.ts`), which keeps
`@cromdb/vue` outside the bundle so an app has one copy of the
composables, then their `.d.ts` files with `vue-tsc`
(`scripts/components-types.mjs`). `npm run typecheck` checks the
components, their tests and their browser tests' app with `vue-tsc` too.

`vue-tsc` runs on TypeScript 6, as it can't run on TypeScript 7 yet: it
needs TypeScript's JavaScript compiler, which 7 no longer has. So
`package.json` has TypeScript 6 as `typescript6` (pinned to ~6.0), used
only by `scripts/vue-tsc.mjs`, and the root `package.json` overrides every
other `typescript` to 7 (without that, npm puts TypeScript 6 at the root
for `vue-tsc`'s own parts). Everything else, the composables included, is
compiled by TypeScript 7. Drop all three once a `vue-tsc` release runs on
TypeScript 7: check at each release. `scripts/check-package.mjs` checks
the packed components' types with both: `vue-tsc` on TypeScript 6 in an
app's `.vue` files, and TypeScript 7 in a plain `.ts` file.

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
a short example of the composables in use. Last, the
[first app tutorial](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/first-app.md)'s app (`e2e/first-app`, built from
the files the tutorial shows) runs on another port of the same host as the
server (`playwright.first-app.config.ts`). A unit test checks that the
tutorial's code blocks are those files, and `scripts/check-package.mjs`
typechecks and builds them with `vue-tsc` as a project made by
`npm create vue` does. Then the components' test app (`e2e/components`,
the task form, written as `.vue` files) on its own server
(`playwright.components.config.ts`): read mode, edit mode, read only, a
phone's width, dark mode, the questions before Cancel and Delete, and the
keyboard alone, each screen checked with axe. Set `CROMDB_SCREENS` to a
folder to save screenshots of the main moments.
