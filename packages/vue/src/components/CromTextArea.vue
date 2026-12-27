<script setup lang="ts">
// Plain text over several lines; read mode keeps the line breaks. Empty is "".

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { plainText } from "./format.js";

const props = withDefaults(
  defineProps<
    FieldProps & {
      placeholder?: string;
      /** Lines shown before it scrolls. */
      rows?: number;
    }
  >(),
  { rows: 3 },
);

const field = useCromField<unknown>(fieldOptions(props, "CromTextArea"));
describeField(field, { edits: (value) => typeof value === "string" && !value.includes("\r") });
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
