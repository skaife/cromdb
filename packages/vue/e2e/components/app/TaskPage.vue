<script setup lang="ts">
import { ref } from "vue";
import { CromCheckbox, CromDateField, CromForm, CromList, CromNumberField, CromPersonField, CromSelect, CromTextArea, CromTextField } from "@cromdb/vue/components";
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
// ?items: the task's items, a list of its children, ticked off in read mode too.
const items = new URLSearchParams(location.search).has("items");
// ?resolver: in conflict, the banner opens the resolver (no conflict link).
const conflictLink = new URLSearchParams(location.search).has("resolver") ? undefined : (id: string) => `/conflicts/${encodeURIComponent(id)}`;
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
    <section v-if="items" class="items" aria-labelledby="items-heading">
      <h3 id="items-heading" class="items__heading">Items</h3>
      <CromList :db="db" children thing="item" label="Items">
        <template #row="{ document }">
          <CromForm :db="db" :id="document.id" thing="item" :action-bar="false" :meta="false" mode="read">
            <CromCheckbox name="/done" :label="String(document.content['text'])" save-on-change />
          </CromForm>
        </template>
        <template #add>
          <CromForm :db="db" thing="item" after-save="reset" :initial="() => ({ done: false })" :texts="{ 'action.save': 'Add item' }">
            <CromTextField name="/text" label="New item" />
          </CromForm>
        </template>
      </CromList>
    </section>
  </CromForm>
</template>

<style>
/* The task's own layout, whichever page styles are used. */
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--crom-field-gap);
}

.items {
  display: flex;
  flex-direction: column;
  gap: var(--crom-space-2);
}

.items__heading {
  margin: 0;
  font-size: var(--crom-font-size-small);
  font-weight: var(--crom-label-weight);
  color: var(--crom-color-text-muted);
}

@media (max-width: 480px) {
  .pair {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
