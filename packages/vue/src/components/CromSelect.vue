<script setup lang="ts">
// One choice from a list. Options are strings, or { value, label } for
// values that aren't the text shown. No choice is null. A value the
// options don't hold (saved by another app, say) is shown and kept.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { useCromField, type SelectOption } from "./field.js";
import { plainText } from "./format.js";

const props = defineProps<{
  name: string;
  label: string;
  options: readonly SelectOption[];
  mode?: "read" | "edit";
  noRestore?: boolean;
  /** In read mode, save the field as soon as a choice is made (see useCromField). */
  saveOnChange?: boolean;
  hint?: string;
}>();

const field = useCromField<unknown>({ name: props.name, mode: () => props.mode, noRestore: () => props.noRestore, saveOnChange: () => props.saveOnChange, component: "CromSelect" });
const items = computed(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
/** The current value isn't among the options. */
const other = computed(() => {
  const value = field.value.value;
  return value !== null && value !== undefined && !items.value.some((item) => sameValue(item.value, value));
});
const chosen = computed({
  get: () => {
    const value = field.value.value;
    if (value === null || value === undefined) return "";
    const index = items.value.findIndex((item) => sameValue(item.value, value));
    return index < 0 ? "other" : String(index);
  },
  set: (choice: string) => {
    if (choice === "other") return;
    field.value.value = choice === "" ? null : items.value[Number(choice)]?.value;
  },
});
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="select" :format="labelOf">
    <select :id="field.id" v-model="chosen" class="crom-field__control" :aria-describedby="describedby" :aria-busy="field.saving.value || undefined">
      <option value="">{{ field.texts("select.none") }}</option>
      <option v-for="(item, index) in items" :key="index" :value="String(index)">{{ item.label }}</option>
      <option v-if="other" value="other">{{ plainText(field.value.value) }}</option>
    </select>
  </CromFieldShell>
</template>
