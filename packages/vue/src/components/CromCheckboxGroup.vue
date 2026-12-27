<script setup lang="ts">
// Any number of choices, all in view: checkboxes in a fieldset, the label
// its legend. Options as for CromSelect. Stored as a list, in the options'
// order whatever order they were ticked in; none is []. Values the options
// don't hold are shown as more choices at the end, and kept. Read mode
// lists the labels, or with read-as "box" shows the checkboxes, disabled.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps, type SelectOption } from "./field.js";
import { formatList, plainText } from "./format.js";
import { chosenList, inOptionsOrder } from "./lists.js";

const props = defineProps<
  FieldProps & {
    options: readonly SelectOption[];
    /**
     * What read mode shows: "text" (the chosen labels, as a list) or "box"
     * (every choice as a disabled checkbox, ticked or not, in a fieldset
     * with the label its legend). Default "text".
     */
    readAs?: "text" | "box";
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromCheckboxGroup"));
const items = computed(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
const chosen = computed(() => chosenList(field.value.value));
/** The options, then values they don't hold. */
const shownItems = computed(() => [...items.value, ...chosen.value.filter((value) => !items.value.some((item) => sameValue(item.value, value))).map((value) => ({ value, label: plainText(value) }))]);
const format = (value: unknown) => formatList(chosenList(value).map(labelOf), field.locale);
// Read as boxes it is drawn without CromFieldShell, which says the label and the format.
describeField(field, { label: () => props.label, format, edits: Array.isArray });
const box = computed(() => field.mode.value === "read" && props.readAs === "box");
const isChosen = (value: unknown) => chosen.value.some((candidate) => sameValue(candidate, value));
const idOf = (index: number) => (index === 0 ? field.id : `${field.id}-${index}`);
const toggle = (value: unknown, on: boolean) => {
  const others = chosen.value.filter((candidate) => !sameValue(candidate, value));
  field.value.value = inOptionsOrder(on ? [...others, value] : others, items.value);
};
</script>

<template>
  <fieldset
    v-if="box"
    class="crom-field crom-field--read crom-field--checkbox-group crom-field--group crom-field--box"
    :data-crom-field="field.name"
    :aria-describedby="hint === undefined ? undefined : `${field.id}-hint`"
  >
    <legend :id="`${field.id}-label`" class="crom-field__label">{{ label }}</legend>
    <div class="crom-choices">
      <div v-for="(item, index) in shownItems" :key="index" class="crom-choice">
        <input :id="idOf(index)" class="crom-field__check crom-field__check--read" type="checkbox" :checked="isChosen(item.value)" disabled />
        <label class="crom-choice__label" :for="idOf(index)">{{ item.label }}</label>
      </div>
    </div>
    <p v-if="hint !== undefined" :id="`${field.id}-hint`" class="crom-field__hint">{{ hint }}</p>
  </fieldset>
  <CromFieldShell v-else :field="field" :label="label" :hint="hint" type="checkbox-group" :format="format" group>
    <div class="crom-choices" :aria-busy="field.saving.value || undefined">
      <div v-for="(item, index) in shownItems" :key="index" class="crom-choice">
        <input
          :id="idOf(index)"
          class="crom-field__check"
          type="checkbox"
          :checked="isChosen(item.value)"
          @change="toggle(item.value, ($event.target as HTMLInputElement).checked)"
        />
        <label class="crom-choice__label" :for="idOf(index)">{{ item.label }}</label>
      </div>
    </div>
  </CromFieldShell>
</template>
