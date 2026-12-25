<script setup lang="ts">
// A link to a page of the app. A plain click goes there without loading the
// page again; a click with Ctrl, Shift or the middle button opens it as any
// link would.
import { go } from "./router";

const props = defineProps<{ to: string }>();

function clicked(event: MouseEvent): void {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go(props.to);
}
</script>

<template>
  <a :href="to" @click="clicked"><slot /></a>
</template>
