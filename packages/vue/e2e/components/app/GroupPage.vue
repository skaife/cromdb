<script setup lang="ts">
// Two documents in one form: a task and its notes, edited together.
import { ref } from "vue";
import { CromFormGroup, CromSelect, CromTextArea, CromTextField, type DocumentSaveResult } from "@cromdb/vue/components";

defineProps<{ db: string; task: string; notes: string }>();
const results = ref<string>("");
const saved = (got: Record<string, DocumentSaveResult>) => {
  results.value = Object.entries(got)
    .map(([name, result]) => `${name}: ${result === true ? "saved" : result === false ? "not saved" : result.message}`)
    .join(", ");
};
</script>

<template>
  <h2 class="heading">Task and notes</h2>
  <CromFormGroup :documents="{ task: [db, task], notes: [db, notes] }" thing="task" :things="{ notes: 'note' }" @saved="saved">
    <CromTextField name="/title" label="Title" />
    <CromSelect name="/status" label="Status" :options="['Open', 'In progress', 'Done']" />
    <CromTextArea name="/text" label="Notes" doc="notes" />
  </CromFormGroup>
  <p class="results" role="status">{{ results }}</p>
</template>
