<script setup lang="ts">
import { ref } from "vue";
import { CromDateField, CromForm, CromSelect, CromTextArea, CromTextField } from "@cromdb/vue/components";

defineProps<{ db: string; id: string | null }>();

const deleted = ref(false);
const statuses = ["Open", "In progress", "Done"];
const people = ["Ada Admin", "Bob Baker"];
// ?quick: Status saves as soon as it is chosen, in read mode too.
const quick = new URLSearchParams(location.search).has("quick");
const conflictLink = (id: string) => `/conflicts/${encodeURIComponent(id)}`;
</script>

<template>
  <p v-if="deleted" role="status">The task was deleted.</p>
  <CromForm v-else :db="db" :id="id" thing="task" title="/title" allow-delete :conflict-link="conflictLink" @deleted="deleted = true">
    <CromTextField name="/title" label="Title" />
    <div class="pair">
      <CromDateField name="/due" label="Due" />
      <CromSelect name="/status" label="Status" :options="statuses" :save-on-change="quick" :hint="quick ? 'Saves as soon as you choose' : undefined" />
    </div>
    <CromSelect name="/assignee" label="Assignee" :options="people" />
    <CromTextArea name="/notes" label="Notes" />
  </CromForm>
</template>
