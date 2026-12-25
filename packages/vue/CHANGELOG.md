# Changelog

`@cromdb/vue`, Vue 3 composables on `@cromdb/client`. While it is 0.x, a
release may change the API; this file says what changed.

## 0.2.1 (2026-12-25)

Fixes to the components.

- A row of `CromList` or `CromTable` now shows a conflict that arrives, or
  ends, at the version already shown, and a change in what the person may
  do, when the list is read again. Before, a row's form kept what it had
  until the document's version changed. Unsaved work and a save on its way
  are left as they are. `useDocument`'s `document` option takes them the
  same way.
- `CromConflictResolver` offers only what the person may do: Keep for a
  version whose writers include the person, new content starting from
  those versions, and Delete for a person who may delete the document.
  Someone who may not change the document sees the versions with a note
  saying who can resolve it, under the title "This task is in conflict"
  (`form.conflict.title`) in place of Resolve the conflict, and the form's
  banner says See the versions. The resolver's dialog is named by its
  title.
- On a narrow screen (under 30rem), `CromConflictResolver` shows the
  versions one under the other, each with its fields, the ones that differ
  marked, and its own Keep button, in place of a table that scrolls
  sideways. Its introduction says "shown below" in place of "side by side
  below", which fits both.
- When the server can't be reached, the components say "The server can't
  be reached. Check the connection and try again." in place of the
  browser's words. A change or deletion refused for access (403) says "You
  may not change this task." (or delete) in place of the server's message,
  which names IDs. A field that saves on change says the same. The
  composables' `error` still holds the error itself.
- New texts, for translations: `form.conflict.see`,
  `resolver.introReadOnly`, `resolver.readOnly`, `resolver.keepNotWriter`,
  `resolver.versionsStacked`, `error.unreachable`, `error.notAllowed` and
  `error.notAllowedDelete`.

## 0.2.0 (2026-12-24)

Components, in `@cromdb/vue/components`, and some additions and fixes to
the composables. The
[components guide](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/components.md)
covers them, with a family shopping list as the worked example.

Needs Vue 3.5.2 or later (0.1.0 needed 3.5): the components' types use a
type parameter that Vue 3.5.2 added. It installs `@cromdb/client` 0.1.0,
as before.

Components:

- `CromForm`: a document in read and edit modes, with its buttons, and a
  banner for each state an app meets: someone else saved first (with the
  person's own value for each field, and Restore), the document deleted
  elsewhere, the session ended, unsaved work restored, and a conflict,
  which opens the resolver when the app gives no link of its own.
- Fields: text, text area, number, date, time, datetime, checkbox,
  select, radio group, combobox, checkbox group, multi-select, tags and
  person. `CromField` draws one by its type's name; an app's own fields
  use `useCromField` and `CromFieldShell`. Empty dates and times are
  `null`.
- `save-on-change`: in read mode, a field saved as soon as it is changed,
  for a person who may change the document.
- Values computed from other fields (`derive`), and defaults (`default`).
- `CromFormGroup`: several documents edited together, saved one after
  another (not as one).
- `CromList` (every match or in pages, sorted and grouped, a document's
  children too) and `CromTable` (pages, sorting, selection).
- `CromConflictResolver`.
- `CromCheckbox` and `CromCheckboxGroup` take `read-as="box"`: in read
  mode, disabled checkboxes in place of the words.
- `CromSessionBar`, `CromPersonName` and `CromConfirmDialog`.
- Styles: `base.css` with the Clean, Compact and High contrast themes,
  light and dark, and an optional `starter-page.css`.
- Texts in English, which an app replaces or translates through
  `createCromDB()`'s `texts`, `translate` and `locale`.

Composables:

- `useDocument()`: `saveChange(field, value, also?)` saves one field (and
  the fields in `also` with it) at once; the `document` option starts from
  a document the app already has, with no first request.
- `useFind()`: the `all` option reads every match, as one page.
- Fixed: a server render that showed a name the server couldn't look up
  held the process for up to 60 seconds, and one that used
  `useFind()`'s `refreshEvery` left a timer that never stopped. Timers
  now start only in the browser.
- Fixed: `discard()` on a document deleted elsewhere showed it as there
  again. It stays gone now.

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
