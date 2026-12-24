<script setup lang="ts">
// Every task, a page of three at a time, in the server's order.
import { CromList } from "@cromdb/vue/components";

defineProps<{ db: string }>();
</script>

<template>
  <h2 class="heading">All tasks</h2>
  <CromList :db="db" :filter="{ where: { kind: 'task' } }" :limit="3" thing="task" title="/title" label="Tasks" />
</template>
