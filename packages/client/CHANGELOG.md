# Changelog

`@cromdb/client`, a typed client for CromDB Server's HTTP API. While it is
0.x, a release may change the API; this file says what changed.

## 0.1.0 (not yet published)

The first version.

- `createClient()`: documents (read, make, save, delete), finding in
  pages, conflicts, people's names, signing in and out, and every other
  operation of the API through `call()`, typed from the server's route
  table.
- Datetimes are `Date` in content both ways, through the document's
  `fieldTypes`, and in a find filter's `where`.
- Refusals throw `CromDBError` with the server's status, code, message and
  details. Temporary 503s (`SYNC_PENDING`, `DATABASE_RESTORING`,
  `JOINING`) are tried again after `Retry-After`, for up to `retryFor`.
- `onSessionEnded()` hears every 401 but `CROSS_SITE`.
- Apps on another address of the same site, once the server lists them:
  the session cookie is sent with every call when the server's origin
  isn't the page's; `login()` and `loginUrl()` come back to the page's
  full address; `logout(returnTo?)` comes back to the app. The server's
  401 for an app on another site is the error code `CROSS_SITE`.
- `logout(returnTo)` on the server's own origin comes back to the path
  given; a plain `logout()` still ends at the server's home page.
