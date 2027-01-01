# @cromdb/admin-ui

> **Status: 0.x, private.** This package isn't published. It is the admin
> UI that CromDB Server serves at `/`: logging in, the list of databases, a
> database's tabs (its documents, with an inspector to read and edit them
> and to resolve conflicts, its access, its replicas, its backups and its
> settings), and for server admins People, Invitations, the server's
> Settings, Backups, Status and Servers. Not for production use.

It shows how servers sync: on Servers, every server of the deployment, how
the last sync with each went and when the next is; on a database's Replicas
tab, the servers that hold it. A database takes changes as soon as its server
has started. Only one whose server can't tell whether its file is the latest
waits for a first sync, as the directory's people and invitations do, and
Take changes now ends the wait. When an old file of a database was put back,
Status and the database's page say so, with one button, Bring it up to date.
The server's README says what each of these does, under Servers that sync and
An old file put back.

The words in the pages are the ones defined in the server's README under
Servers that sync: a replica, a backup or an old file is never called a
copy. A test (`test/words.test.ts`) looks for that.

A React page, built with Vite into `dist/`, which the server serves beside
its API. How the server serves it, and how to run it while working on it,
is in the server's README under The admin UI
([../server/README.md](../server/README.md)).

## Scripts

- `npm run build`: builds `dist/`.
- `npm run dev`: the Vite dev server on http://localhost:5173, passing
  `/api` and `/auth` on to a running server (by default
  `npm run dev:server -w @cromdb/server`).
- `npm run typecheck`
- `npm test`: the component tests (vitest, in jsdom).
- `npm run test:browser`: the browser tests (Playwright), against the
  server's dev server with its fake login provider. Build everything first
  (`npm run build` at the root). Set `CROMDB_SCREENS` to a folder to save a
  screenshot of each screen.
- `npm run gen:api`: writes `src/api/schema.ts`, the API's types, from the
  server's route table, with the generator in `@cromdb/client`
  (`packages/client/scripts`). Run it after changing a route; a test fails
  while the file differs from what the route table gives.

## Browsers

The browser tests run every screen in Chromium and Firefox, at desktop and
phone width. `@playwright/test` is pinned to an exact version, 1.66.1,
because the Firefox build comes with it: 1.65.1's crashed during the
documents tests in some runs (a segfault in Firefox's content process, not
an error in the page), and 1.66.1's ran them all cleanly. Before moving it,
run the Firefox tests several times.
