<script setup lang="ts">
// A date with no time and no time zone, stored as "2026-12-30": the same
// day wherever it is read. Read mode writes it in the app's locale. No date
// is null.

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { useCromField } from "./field.js";
import { formatDate } from "./format.js";

const props = defineProps<{
  name: string;
  label: string;
  mode?: "read" | "edit";
  noRestore?: boolean;
  /** In read mode, save the field as soon as it is changed (see useCromField). */
  saveOnChange?: boolean;
  hint?: string;
  /** The first date offered, as "2026-01-01". */
  min?: string;
  /** The last date offered. */
  max?: string;
}>();

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, saveOnChange: () => props.saveOnChange, component: "CromDateField" });
const date = computed({
  get: () => (typeof field.value.value === "string" ? field.value.value : ""),
  set: (value: string) => {
    field.value.value = value === "" ? null : value;
  },
});
const format = (value: unknown) => formatDate(value, field.locale);
/** A field that saves on change saves once the date is chosen (change), not on each part typed. */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) date.value = (event.target as HTMLInputElement).value;
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) date.value = (event.target as HTMLInputElement).value;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="date" :format="format">
    <input
      :id="field.id"
      :value="date"
      class="crom-field__control"
      type="date"
      :min="min"
      :max="max"
      :aria-describedby="describedby"
      :aria-busy="field.saving.value || undefined"
      @input="typed"
      @change="committed"
    />
  </CromFieldShell>
</template>
