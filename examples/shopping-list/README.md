# Family Shopping

An example app on [`@cromdb/vue`](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md)'s
components: shopping lists a family shares through a CromDB Server. It is
made the way an app outside this repository is made, with its own
`package.json`, `.vue` files, Vite and `vue-tsc`. The
[components guide](https://github.com/skaife/cromdb/blob/main/packages/vue/docs/components.md)
walks through it.

> The app uses `@cromdb/vue` 0.4.0 and `@cromdb/client` 0.2.0, from npm.

## What it does

- One database, found by its name, "Shopping". Everyone with access to it
  is the family and sees every list. Access is set on the server, for the
  whole database, as for any database.
- Each list is a document `{ name }`. Each item is a document that belongs
  to its list: `{ item, note, done }`, the note `""` when there is none.
- A list's items are grouped To get and In the cart, each by name. Ticking
  an item saves at once and moves it to the cart. A tick that came too late
  (someone changed the item first) isn't saved, and the item's row says so.
  When someone else had already ticked it, nothing needs saving: the item
  moves to the cart, and its row says who ticked it.
- "Clear the cart" deletes every ticked item. One that someone un-ticked
  meanwhile stays, and a note says how many stayed.
- The list reads again every 30 seconds and when the tab comes back into
  view, and the footer says who made the newest change, or that the last
  check failed.
- An item changed on two servers at once says so in its row, with who made
  the other change, and opens the two versions to choose from.
- A person with read-only access to the database sees every list and item,
  with the ticks, and none of the controls that would change them: no "Add
  an item", no "New list", no "Clear the cart", no Edit. An item's address
  opened directly shows it read only.

## Run it

To see it without Node, on two servers with a login service, all on your
own machine, use the
[try setup](https://github.com/skaife/cromdb/blob/main/docker/try/README.md):
Docker builds the app and serves it beside the servers.

You need Node 24, and a CromDB Server with a database called "Shopping"
(see the [Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md)).
Give the family access to it in the admin UI: readers, writers and
creators for those who shop, readers only for those who should only look.
The app runs on another address of the same site as the server, so a
server admin lists its origin, `http://localhost:5173`, on the admin UI's
Settings page under Apps on other addresses. For Sign out to come back to
the app, register `http://localhost:8080/auth/logged-out` at the login
service too, as a post-logout redirect URI (see
[Running an app on another address](https://github.com/skaife/cromdb/blob/main/packages/client/README.md#running-an-app-on-another-address)).

With the server on `http://localhost:8080`:

```sh
git clone https://github.com/skaife/cromdb.git
cd cromdb/examples/shopping-list
npm ci
VITE_CROMDB_SERVER=http://localhost:8080 npm run dev
```

In PowerShell, the last line is two:

```powershell
$env:VITE_CROMDB_SERVER = "http://localhost:8080"
npm run dev
```

Then open http://localhost:5173. Nothing else in the repository needs to be
built: the app's packages come from npm.

### A built copy, served on its own

`npm run build` writes the app to `dist`. Any web server can serve it, as
long as every address the app has (`/lists/...`, `/items/...`) gets
`index.html`. Name the CromDB server in `dist/config.json`:

```json
{ "server": "https://db.home.example.org" }
```

The `config.json` the build writes names none, and the app then calls the
address it is served from. `VITE_CROMDB_SERVER`, when set for the build or
for `npm run dev`, comes first.

## Check it

`npm run typecheck` needs nothing more. The browser tests run beside the
repository's own server, so they need the whole repository built, and the
browsers. From the repository's root:

```sh
npm ci
npm run build
cd examples/shopping-list
npm ci
npx playwright install chromium firefox
npm run typecheck
npm run test:browser
```

To check the app against the packages of the same commit instead of the
ones on npm, as CI does, run `npm run use-packed` before the last two. It
replaces `@cromdb/client` and `@cromdb/vue` with tarballs packed from the
repository's build, the files a release would publish, and changes neither
`package.json` nor the lockfile. `npm ci` puts the ones from npm back.

The browser tests build the app and run it in Chromium and Firefox beside
a CromDB Server of their own, the repository's development server, with
its stand-in login service and three people: Ada and Bob, who may change
the lists, and Ivy, who may only read them. Set `CROMDB_SCREENS` to a
folder to keep screenshots of each screen.
