<script setup lang="ts">
// A task's conflict, resolved on a page of its own.
import { ref } from "vue";
import { CromConflictResolver } from "@cromdb/vue/components";

defineProps<{ db: string; id: string }>();
const how = ref("");
</script>

<template>
  <CromConflictResolver :db="db" :id="id" thing="task" @resolved="how = $event" />
  <p class="results" role="status">{{ how === "" ? "" : `Resolved: ${how}` }}</p>
</template>
