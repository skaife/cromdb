<script setup lang="ts">
import { ref } from "vue";
import { CromCheckbox, CromDateField, CromForm, CromNumberField, CromPersonField, CromSelect, CromTextArea, CromTextField } from "@cromdb/vue/components";
import { useFamily, useTaskAccess } from "./family.ts";

const props = defineProps<{ db: string; id: string | null }>();

const deleted = ref(false);
const statuses = ["Open", "In progress", "Done"];
const family = useFamily(() => props.db);
const access = useTaskAccess();
// ?quick: Done, Status and Assignee save as soon as they are changed, in read mode too, and Progress follows Status.
const quick = new URLSearchParams(location.search).has("quick");
const progress: Record<string, number> = { Open: 0, "In progress": 0.5, Done: 1 };
const progressOf = (content: Record<string, unknown>) => progress[String(content["status"])] ?? null;
const conflictLink = (id: string) => `/conflicts/${encodeURIComponent(id)}`;
</script>

<template>
  <p v-if="deleted" role="status">The task was deleted.</p>
  <CromForm v-else :db="db" :id="id" thing="task" title="/title" allow-delete :access="access" :conflict-link="conflictLink" @deleted="deleted = true">
    <CromTextField name="/title" label="Title" />
    <div class="pair">
      <CromDateField name="/due" label="Due" />
      <CromSelect name="/status" label="Status" :options="statuses" :save-on-change="quick" :hint="quick ? 'Saves as soon as you choose' : undefined" />
    </div>
    <CromNumberField v-if="quick" name="/progress" label="Progress" percent :derive="progressOf" />
    <CromPersonField name="/assignee" label="Assignee" :options="family" :save-on-change="quick" hint="The assignee may change the task too" />
    <CromCheckbox v-if="quick" name="/done" label="Done" save-on-change :default="false" />
    <CromTextArea name="/notes" label="Notes" />
  </CromForm>
</template>
