# Changelog

`@cromdb/vue`, Vue 3 composables on `@cromdb/client`. While it is 0.x, a
release may change the API; this file says what changed.

## 0.1.0

The first version.

Needs CromDB Server 0.7.0 or later for an app on another address, and for
`logout(returnTo)` on the server's own address to come back to the path.
With Server 0.6.0, an app served from the server's own address works, but
`logout()` always ends at the server's home page.

Needs Vue 3.5 or later. It installs `@cromdb/client` 0.1.0.

- `createCromDB()` and `useCromDBClient()`.
- `useSession()`: the person signed in, and a session that ends.
  `crossSite` when the server answers `CROSS_SITE`, for an app on another
  site; `logout(returnTo?)`.
- Apps on another address of the same site, through `baseUrl` and the
  client.
- `useDatabases()`.
- `usePersonName()`: names asked in batches and kept for the app, asked
  again while they catch up.
- `useFind()`: lists in pages, refreshed when the app asks, or on focus or
  a timer when asked to.
- `useConflict()`: reading and resolving a document's conflict.
- `useDocument()`: a draft (working copy) saved on request; when someone
  else saved first, theirs in the draft and mine and base kept, with the
  changed fields and `restore()`; a document gone saved as a new one,
  under the old one's parent unless told otherwise (error `PARENT_GONE`
  when that parent is gone too); a background check for changes
  elsewhere. One state per document in an app.
- `useNewDocument()`: a draft for a new document.
- Unsaved work kept in the tab's storage across a refresh, a session that
  ended and signing in again, restored with `draftRestored` (and the
  "someone else saved first" state when the document moved on meanwhile);
  removed by a save, `discard()` and `logout()`, and for everyone else
  when a different person signs in. A warning before leaving the page with
  unsaved work.
