<script setup lang="ts">
// Any number of choices from a longer list: a listbox where several may be
// chosen (WAI-ARIA listbox, aria-multiselectable). Up and Down move, Home
// and End go to the first and last, Space or Enter chooses or unchooses;
// the focus stays on the list, the option moved to is its active
// descendant. Options as for CromSelect. Stored as a list in the options'
// order; none is []. Values the options don't hold are kept, at the end.

import { computed, ref } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps, type SelectOption } from "./field.js";
import { formatList, plainText } from "./format.js";
import { scrollToOption } from "./listbox.js";
import { chosenList, inOptionsOrder } from "./lists.js";

const props = defineProps<
  FieldProps & {
    options: readonly SelectOption[];
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromMultiSelect"));
describeField(field, { edits: Array.isArray });
const items = computed(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
const chosen = computed(() => chosenList(field.value.value));
const shownItems = computed(() => [...items.value, ...chosen.value.filter((value) => !items.value.some((item) => sameValue(item.value, value))).map((value) => ({ value, label: plainText(value) }))]);
const format = (value: unknown) => formatList(chosenList(value).map(labelOf), field.locale);
const isChosen = (value: unknown) => chosen.value.some((candidate) => sameValue(candidate, value));
const active = ref(-1);
const optionId = (index: number) => `${field.id}-option-${index}`;

function toggle(index: number): void {
  const item = shownItems.value[index];
  if (item === undefined) return;
  active.value = index;
  const others = chosen.value.filter((candidate) => !sameValue(candidate, item.value));
  field.value.value = inOptionsOrder(isChosen(item.value) ? others : [...others, item.value], items.value);
}

function moveTo(index: number): void {
  const last = shownItems.value.length - 1;
  active.value = Math.max(0, Math.min(index, last));
  scrollToOption(optionId(active.value));
}

function keydown(event: KeyboardEvent): void {
  switch (event.key) {
    case "ArrowDown":
      moveTo(active.value + 1);
      break;
    case "ArrowUp":
      moveTo(active.value < 0 ? 0 : active.value - 1);
      break;
    case "Home":
      moveTo(0);
      break;
    case "End":
      moveTo(shownItems.value.length - 1);
      break;
    case " ":
    case "Enter":
      if (active.value >= 0) toggle(active.value);
      break;
    default:
      return;
  }
  event.preventDefault();
}

/** Coming in with the keyboard: the first chosen option, or the first. */
function focused(): void {
  if (active.value < 0) active.value = Math.max(0, shownItems.value.findIndex((item) => isChosen(item.value)));
}
</script>

<template>
  <CromFieldShell v-slot="{ describedby, labelId }" :field="field" :label="label" :hint="hint" type="multi-select" :format="format">
    <ul
      :id="field.id"
      class="crom-listbox"
      role="listbox"
      tabindex="0"
      aria-multiselectable="true"
      :aria-labelledby="labelId"
      :aria-describedby="describedby"
      :aria-activedescendant="active >= 0 ? optionId(active) : undefined"
      :aria-busy="field.saving.value || undefined"
      @keydown="keydown"
      @focus="focused"
    >
      <li
        v-for="(item, index) in shownItems"
        :id="optionId(index)"
        :key="index"
        :class="['crom-listbox__option', index === active ? 'crom-listbox__option--active' : null]"
        role="option"
        :aria-selected="isChosen(item.value)"
        @click="toggle(index)"
      >
        {{ item.label }}
      </li>
    </ul>
  </CromFieldShell>
</template>
