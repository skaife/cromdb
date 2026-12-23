<script setup lang="ts">
// Plain text over several lines; read mode keeps the line breaks. Empty is "".

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { useCromField } from "./field.js";
import { plainText } from "./format.js";

const props = withDefaults(
  defineProps<{
    name: string;
    label: string;
    mode?: "read" | "edit";
    noRestore?: boolean;
    hint?: string;
    placeholder?: string;
    /** Lines shown before it scrolls. */
    rows?: number;
  }>(),
  { rows: 3 },
);

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, component: "CromTextArea" });
const text = computed({
  get: () => plainText(field.value.value),
  set: (value: string) => {
    field.value.value = value;
  },
});
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="textarea">
    <textarea
      :id="field.id"
      v-model="text"
      class="crom-field__control"
      :rows="rows"
      :placeholder="placeholder"
      :aria-describedby="describedby"
    ></textarea>
  </CromFieldShell>
</template>
