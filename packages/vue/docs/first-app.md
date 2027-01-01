# Your first app

From a running CromDB Server to a small notes app in Vue: a list of notes,
a form to add one, and an editor that copes with someone else saving the
same note first and keeps unsaved work across a refresh. About fifteen
minutes.

This page stands on its own. For more, it leans on:

- [@cromdb/vue's README](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md):
  every composable, and Troubleshooting.
- [@cromdb/client's README](https://github.com/skaife/cromdb/blob/main/packages/client/README.md):
  the client under the composables, and apps on another address.
- [The Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md):
  running the server and the login service.

The code on this page is the code of a test that runs in real browsers
whenever CromDB changes, and a project made as below typechecks and builds
it.

## What you need

- A CromDB Server, 0.7.0 or later, that you can sign in to as a server
  admin. The [Docker guide](https://github.com/skaife/cromdb/blob/main/docker/README.md)
  sets one up. This page takes it to be at `http://localhost:8080`; if
  yours is elsewhere, see step 2.
- Node.js 24.13.1 or later, with npm.

## 1. Make a database and copy its ID

In the admin UI, open Databases, then New database. Name it `Notes` and
Create. Open the new database, then its Settings tab: Database ID shows
something like `0b5c3a1e-7f2d-4c8e-9a61-2d4f8e3b9c07`. Copy it.

Every call takes this ID, never the name. Giving the name instead gets
"There is no database Notes that you can see. Databases are addressed by
ID, not by name".

You made the database, so you are its admin and may read and write in
it. Other people need access first, in its Access tab.

## 2. List the app's address

The app runs on Vite's dev server, at `http://localhost:5173`, and calls
CromDB on `http://localhost:8080`. The server answers a page on another
address only once a server admin lists it. In the admin UI, open Settings
(under Server), find Apps on other addresses, choose Add an app, type
`http://localhost:5173`, and Save settings.

The two must be the same site for the browser to send the person's
session with the app's calls. The same host on another port is the same
site, so `localhost:5173` and `localhost:8080` work together. Use the same
host name in both: `localhost` and `127.0.0.1` are different sites.

Sign out comes back to the app by way of the server, and the login service
has to allow that address. In Keycloak: Clients, `cromdb`, add
`http://localhost:8080/auth/logged-out` to Valid post logout redirect
URIs, beside `http://localhost:8080/`, and Save. Without it, Sign out ends
at Keycloak's page "Invalid redirect uri".

**If CromDB runs on another machine**, such as a VM at `192.168.1.20`,
whose public URL is `http://192.168.1.20:8080`: list
`http://192.168.1.20:5173`, register
`http://192.168.1.20:8080/auth/logged-out`, set `baseUrl` to
`"http://192.168.1.20:8080"` in step 4, run the app with
`npm run dev -- --host`, and open `http://192.168.1.20:5173`. The same IP
address on another port is the same site; a different IP address is a
different site. The server warns that a plain `http://` address leaves the
machine: fine for a try on a network you trust, but use HTTPS for real.

## 3. Make the project

```sh
npm create vue@latest notes -- --ts --bare
cd notes
npm install
npm install @cromdb/vue vue
```

`--ts --bare` makes a TypeScript project with no example code, without
asking questions. Leave its `vite.config.ts` as it is.

## 4. main.ts

Replace `src/main.ts` with:

<!-- file: e2e/first-app/src/main.ts -->
```ts
import { createApp } from "vue";
import { createCromDB } from "@cromdb/vue";
import App from "./App.vue";

createApp(App)
  .use(createCromDB({ baseUrl: "http://localhost:8080" }))
  .mount("#app");
```

`baseUrl` is the server's public URL. An app served from the server's own
address leaves it out.

## 5. App.vue

Replace `src/App.vue` with the following, and paste your database's ID in
place of `PASTE-YOUR-DATABASE-ID-HERE`.

<!-- file: e2e/first-app/src/App.vue -->
```vue
<script setup lang="ts">
import { ref } from "vue";
import { useDocument, useFind, useNewDocument, useSession } from "@cromdb/vue";

// The database's ID, from its Settings tab in the admin UI: not its name.
const DATABASE_ID = "PASTE-YOUR-DATABASE-ID-HERE";

interface Note {
  title: string;
  text: string;
}

const { person, sessionEnded, crossSite, loading, login, logout } = useSession();

// Nothing is asked of the database until someone has signed in. person
// stays set when a session ends, so an open note keeps its draft.
const db = () => (person.value === null ? null : DATABASE_ID);

const { documents, refresh, error: listError } = useFind<Note>(db);

// The note being edited: null until one is clicked, and useDocument asks
// for nothing while it is null.
const openId = ref<string | null>(null);
const { draft, dirty, saving, save, remove, stale, restore, dismiss, draftRestored, error } =
  useDocument<Note>(db, openId);

const {
  draft: newNote,
  dirty: newDirty,
  save: saveNew,
} = useNewDocument<Note>(db, { initial: () => ({ title: "", text: "" }) });

async function add() {
  const made = await saveNew();
  if (made !== null) {
    await refresh();
    openId.value = made.id;
  }
}

async function saveNote() {
  if (await save()) await refresh();
}

async function deleteNote() {
  if (await remove()) {
    openId.value = null;
    await refresh();
  }
}

const show = (value: unknown) => (value === undefined || value === "" ? "(empty)" : String(value));
</script>

<template>
  <p v-if="crossSite">This app can't reach CromDB from where it is served.</p>
  <p v-else-if="loading && person === null">Loading</p>
  <button v-else-if="person === null" @click="login()">Sign in</button>

  <main v-else>
    <p>
      Signed in as {{ person.displayName ?? person.email }}
      <button @click="logout()">Sign out</button>
    </p>
    <p v-if="sessionEnded">
      Your session ended. Your changes are kept.
      <button @click="login()">Sign in again</button>
    </p>
    <p v-if="listError">{{ listError.message }}</p>

    <form @submit.prevent="add">
      <input v-model="newNote.title" placeholder="New note" aria-label="New note" />
      <button :disabled="!newDirty">Add</button>
    </form>

    <ul>
      <li v-for="note in documents" :key="note.id">
        <button @click="openId = note.id">{{ note.content.title || "(no title)" }}</button>
      </li>
    </ul>

    <section v-if="draft">
      <p v-if="draftRestored">Unsaved changes restored.</p>
      <input v-model="draft.title" aria-label="Title" />
      <textarea v-model="draft.text" aria-label="Text"></textarea>
      <button :disabled="!dirty || saving" @click="saveNote">Save</button>
      <button @click="deleteNote">Delete</button>
      <p v-if="error">{{ error.message }}</p>

      <div v-if="stale?.reason === 'changed'">
        <p>Someone else saved this note first. Their version is above.</p>
        <ul>
          <li v-for="change in stale.pending" :key="change.field">
            {{ change.field }}: yours {{ show(change.mine) }}, theirs {{ show(change.theirs) }}
            <button @click="restore(change.field)">Restore mine</button>
          </li>
        </ul>
        <button @click="dismiss()">Done</button>
      </div>
      <p v-if="stale?.reason === 'gone'">Someone deleted this note.</p>
    </section>
  </main>
</template>
```

What it does:

- **`useSession()`** asks once who is signed in. `person` is null until
  someone is; `login()` leaves for the login service and comes back to
  this page. `sessionEnded` turns true when a session ends mid-use.
- **`db`** is a getter that gives null until someone signs in. The
  composables take a database or document ID as a value, a ref or a
  getter, follow it, and ask for nothing while it is null.
- **`useFind(db)`** is one page of the notes, oldest first. It asks again
  only when told to (`refresh()`), so the app refreshes after each change.
- **`useDocument(db, openId)`** edits one note, in the same component as
  the list: with `openId` null, `draft` is null and nothing is asked.
  `draft` is the working copy; `v-model` edits it and `save()` saves it.
- **`useNewDocument(db)`** is the form for a new note. `save()` makes it
  and returns it, and the form starts again.

When someone else saved the note after it was opened, `save()` returns
false and their version is put in the form. The form is then clean:
`dirty` is false and Save is disabled until the person restores a field
or types. `stale.pending` lists each field the person changed, with
`field` (a JSON Pointer such as `/text`), `mine` and `theirs`;
`restore(field)` puts the person's value back in the form, as typing
would.
`dismiss()` closes the panel and keeps the form as it is. The
[Vue README](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md#someone-else-saved-first)
has every field of a change. From 0.3.0, if every field the person
changed already had their value in that version (both fixed the same
typo), nothing is written and nothing is asked: `save()` returns true, the
form shows that version, and `alreadyMade` says who made the change.

## 6. Run it

```sh
npm run dev
```

Open `http://localhost:5173` and Sign in. If you are still signed in to
the admin UI in this browser, the app knows you already and shows your
name instead. Add a note, open it, change it, Save.

## What to try

- **Someone saving first.** Open the app in a second tab, open the same
  note in both, change the text in each, and Save in the second tab, then
  in the first. The first tab shows their version with Save disabled;
  Restore mine puts your text back, and Save saves it.
- **A refresh.** Change a note without saving and refresh the page. Open
  the note again: your change is back, with "Unsaved changes restored".
  Each tab keeps its own unsaved work.
- **The wrong ID.** Put the database's name in `DATABASE_ID` and the list
  says what went wrong.

Nothing shows, or an error does? See Troubleshooting in the
[Vue README](https://github.com/skaife/cromdb/blob/main/packages/vue/README.md#troubleshooting).
