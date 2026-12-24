<script setup lang="ts">
// Any number of choices, all in view: checkboxes in a fieldset, the label
// its legend. Options as for CromSelect. Stored as a list, in the options'
// order whatever order they were ticked in; none is []. Values the options
// don't hold are shown as more choices at the end, and kept.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { fieldOptions, useCromField, type FieldProps, type SelectOption } from "./field.js";
import { formatList, plainText } from "./format.js";
import { chosenList, inOptionsOrder } from "./lists.js";

const props = defineProps<
  FieldProps & {
    options: readonly SelectOption[];
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromCheckboxGroup"));
const items = computed(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
const chosen = computed(() => chosenList(field.value.value));
/** The options, then values they don't hold. */
const shownItems = computed(() => [...items.value, ...chosen.value.filter((value) => !items.value.some((item) => sameValue(item.value, value))).map((value) => ({ value, label: plainText(value) }))]);
const format = (value: unknown) => formatList(chosenList(value).map(labelOf), field.locale);
const toggle = (value: unknown, on: boolean) => {
  const others = chosen.value.filter((candidate) => !sameValue(candidate, value));
  field.value.value = inOptionsOrder(on ? [...others, value] : others, items.value);
};
</script>

<template>
  <CromFieldShell :field="field" :label="label" :hint="hint" type="checkbox-group" :format="format" group>
    <div class="crom-choices" :aria-busy="field.saving.value || undefined">
      <div v-for="(item, index) in shownItems" :key="index" class="crom-choice">
        <input
          :id="index === 0 ? field.id : `${field.id}-${index}`"
          class="crom-field__check"
          type="checkbox"
          :checked="chosen.some((value) => sameValue(value, item.value))"
          @change="toggle(item.value, ($event.target as HTMLInputElement).checked)"
        />
        <label class="crom-choice__label" :for="index === 0 ? field.id : `${field.id}-${index}`">{{ item.label }}</label>
      </div>
    </div>
  </CromFieldShell>
</template>
