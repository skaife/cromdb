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
