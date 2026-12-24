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
    /** In read mode, save the field as soon as it is changed (see useCromField). */
    saveOnChange?: boolean;
    hint?: string;
    placeholder?: string;
    /** Lines shown before it scrolls. */
    rows?: number;
  }>(),
  { rows: 3 },
);

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, saveOnChange: () => props.saveOnChange, component: "CromTextArea" });
const text = computed({
  get: () => plainText(field.value.value),
  set: (value: string) => {
    field.value.value = value;
  },
});
/** Typing changes the draft at once; a field that saves on change saves once the person is done with it (change). */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) text.value = (event.target as HTMLTextAreaElement).value;
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) text.value = (event.target as HTMLTextAreaElement).value;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="textarea">
    <textarea
      :id="field.id"
      :value="text"
      class="crom-field__control"
      :rows="rows"
      :placeholder="placeholder"
      :aria-describedby="describedby"
      :aria-busy="field.saving.value || undefined"
      @input="typed"
      @change="committed"
    ></textarea>
  </CromFieldShell>
</template>
