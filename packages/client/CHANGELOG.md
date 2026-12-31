# Changelog

`@cromdb/client`, a typed client for CromDB Server's HTTP API. While it is
0.x, a release may change the API; this file says what changed.

## 0.2.0

The API's names say replica where they said copy, as CromDB Server 0.8.0
does. An app that only works with documents, conflicts, people and
databases needs no change, unless it uses a name below.

Breaking, old name and new name. The old names are gone:

- `call("getNewCopy")` is now `call("getNewReplica")`; its path
  `.../new-copy` is `.../new-replica`.
- `newCopy` of a `Database` is now `newReplica`.
- `thisCopy`, in the answer of `call("listReplicas")`, is now
  `thisReplica`.
- `copies`, in the answer of `call("getDatabaseBackups")`, is now
  `backups`, and `ofThisCopy` in each is `ofThisReplica`.
- `Schemas["NewCopyMade"]` is now `Schemas["NewReplicaMade"]`.

The renamed parts need CromDB Server 0.8.0. Everything else works with
0.7.0 and 0.7.1 as before; the README says what works across versions.

New, with Server 0.8.0:

- `call()` has `listAccessDifferences`, `dismissAccessDifferences` and
  `oldFileDone`.
- A `Database` has `oldFile`, an old file of it that was put back. The
  other types for replicas, backups, suspects and the server's status have
  the fields Server 0.8.0 added.

The README says that a database is addressed by its ID, not its name, and
its first example does so. It also describes what the calls return, the
filters, and what to do about common errors.

## 0.1.0

The first version.

Needs CromDB Server 0.7.0 or later for an app on another address, and for
`logout(returnTo)` on the server's own address to come back to the path.
With Server 0.6.0, an app served from the server's own address works, but
`logout()` always ends at the server's home page.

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
