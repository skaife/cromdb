<script setup lang="ts">
// A person's display name by ID, as it is now: it updates when the name
// catches up (someone signing in for the first time). Until then the
// fallback (a name saved with the document, say), then "Someone not known
// yet".

import { computed } from "vue";
import { usePersonName } from "@cromdb/vue";
import { useTexts } from "./context.js";
import type { TextsProp } from "./texts.js";

const props = defineProps<{ id: string | null | undefined; fallback?: string | null; texts?: TextsProp }>();
const { texts } = useTexts(() => props.texts);
const { name } = usePersonName(() => props.id);
const shown = computed(() => name.value ?? (props.fallback === undefined || props.fallback === null || props.fallback === "" ? texts("person.unknown") : props.fallback));
</script>

<template>
  <span class="crom-person-name">{{ shown }}</span>
</template>
