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
  /** In read mode, save the field as soon as it is changed (see useCromField). */
  saveOnChange?: boolean;
  hint?: string;
  placeholder?: string;
  autocomplete?: string;
}>();

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, saveOnChange: () => props.saveOnChange, component: "CromTextField" });
const text = computed({
  get: () => plainText(field.value.value),
  set: (value: string) => {
    field.value.value = value;
  },
});
/** Typing changes the draft at once; a field that saves on change saves once the person is done with it (change). */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) text.value = (event.target as HTMLInputElement).value;
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) text.value = (event.target as HTMLInputElement).value;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="text">
    <input
      :id="field.id"
      :value="text"
      class="crom-field__control"
      type="text"
      :placeholder="placeholder"
      :autocomplete="autocomplete"
      :aria-describedby="describedby"
      :aria-busy="field.saving.value || undefined"
      @input="typed"
      @change="committed"
    />
  </CromFieldShell>
</template>
