<script setup lang="ts">
import { useSession } from "@cromdb/vue";
import { CromSessionBar } from "@cromdb/vue/components";
import FieldsPage from "./FieldsPage.vue";
import GroupPage from "./GroupPage.vue";
import TaskPage from "./TaskPage.vue";

const { signedIn, sessionEnded } = useSession();
const parts = location.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent);
// /group/DB/TASK/NOTES: the group; /DB/ID?fields: every field type; /DB/ID: the task.
const group = parts[0] === "group" ? { db: parts[1], task: parts[2], notes: parts[3] } : null;
const [db, id] = parts;
const fields = new URLSearchParams(location.search).has("fields");
</script>

<template>
  <CromSessionBar app-name="Family Tasks" />
  <main class="page">
    <template v-if="signedIn || sessionEnded">
      <GroupPage v-if="group !== null && group.db !== undefined && group.task !== undefined && group.notes !== undefined" :db="group.db" :task="group.task" :notes="group.notes" />
      <FieldsPage v-else-if="fields && db !== undefined && id !== undefined" :db="db" :id="id === 'new' ? null : id" />
      <TaskPage v-else-if="db !== undefined && id !== undefined" :db="db" :id="id === 'new' ? null : id" />
    </template>
    <p v-else-if="!signedIn">Sign in to see the task.</p>
  </main>
</template>
