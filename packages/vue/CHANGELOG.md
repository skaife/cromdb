# Changelog

`@cromdb/vue`, Vue 3 composables on `@cromdb/client`. While it is 0.x, a
release may change the API; this file says what changed.

## 0.1.0 (not yet published)

The first version, in progress.

- `createCromDB()` and `useCromDBClient()`.
- `useSession()`: the person signed in, and a session that ends.
- `useDatabases()`.
- `usePersonName()`: names asked in batches and kept for the app, asked
  again while they catch up.
- `useFind()`: lists in pages, refreshed when the app asks, or on focus or
  a timer when asked to.
- `useConflict()`: reading and resolving a document's conflict.
