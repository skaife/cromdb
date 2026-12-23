<script setup lang="ts">
import { useSession } from "@cromdb/vue";
import { CromSessionBar } from "@cromdb/vue/components";
import TaskPage from "./TaskPage.vue";

const { signedIn, sessionEnded } = useSession();
const [db, id] = location.pathname.split("/").filter((part) => part !== "").map(decodeURIComponent);
</script>

<template>
  <CromSessionBar app-name="Family Tasks" />
  <main class="page">
    <TaskPage v-if="(signedIn || sessionEnded) && db !== undefined && id !== undefined" :db="db" :id="id === 'new' ? null : id" />
    <p v-else-if="!signedIn">Sign in to see the task.</p>
  </main>
</template>
