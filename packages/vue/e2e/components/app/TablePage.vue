<script setup lang="ts">
// Every task as a table: selectable rows, sortable by title and due date.
import { ref } from "vue";
import { CromTable, type TableColumn } from "@cromdb/vue/components";

defineProps<{ db: string }>();
const columns: TableColumn[] = [
  { field: "/title", label: "Title", sortable: true },
  { field: "/due", label: "Due", sortable: true, format: (value) => (typeof value === "string" ? new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "No date") },
  { field: "/status", label: "Status" },
];
const selected = ref<string[]>([]);
</script>

<template>
  <h2 class="heading">Tasks</h2>
  <CromTable :db="db" :filter="{ where: { kind: 'task' } }" :columns="columns" mode="all" caption="Every task" selectable thing="task" @selection-changed="selected = $event" />
  <p class="results" data-selected>{{ selected.length === 0 ? "" : `Selected: ${selected.length}` }}</p>
</template>
