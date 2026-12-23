<script setup lang="ts">
// One line of text. Empty is "".

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { useCromField } from "./field.js";
import { plainText } from "./format.js";

const props = defineProps<{
  name: string;
  label: string;
  mode?: "read" | "edit";
  noRestore?: boolean;
  hint?: string;
  placeholder?: string;
  autocomplete?: string;
}>();

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, component: "CromTextField" });
const text = computed({
  get: () => plainText(field.value.value),
  set: (value: string) => {
    field.value.value = value;
  },
});
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="text">
    <input
      :id="field.id"
      v-model="text"
      class="crom-field__control"
      type="text"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :aria-describedby="describedby"
    />
  </CromFieldShell>
</template>
