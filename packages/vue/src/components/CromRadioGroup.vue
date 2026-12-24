<script setup lang="ts">
// One choice from a few, all in view: radio buttons in a fieldset, the
// label its legend. Options as for CromSelect. No choice is null. A value
// the options don't hold is shown as one more choice, and kept.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { fieldOptions, useCromField, type FieldProps, type SelectOption } from "./field.js";
import { plainText } from "./format.js";

const props = defineProps<
  FieldProps & {
    options: readonly SelectOption[];
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromRadioGroup"));
const items = computed(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
/** The current value isn't among the options: it is one more choice. */
const shownItems = computed(() => {
  const value = field.value.value;
  const other = value !== null && value !== undefined && !items.value.some((item) => sameValue(item.value, value));
  return other ? [...items.value, { value, label: plainText(value) }] : items.value;
});
const choose = (value: unknown) => {
  field.value.value = value;
};
</script>

<template>
  <CromFieldShell :field="field" :label="label" :hint="hint" type="radio" :format="labelOf" group>
    <div class="crom-choices" :aria-busy="field.saving.value || undefined">
      <div v-for="(item, index) in shownItems" :key="index" class="crom-choice">
        <input
          :id="index === 0 ? field.id : `${field.id}-${index}`"
          class="crom-field__check"
          type="radio"
          :name="field.id"
          :checked="sameValue(item.value, field.value.value)"
          @change="choose(item.value)"
        />
        <label class="crom-choice__label" :for="index === 0 ? field.id : `${field.id}-${index}`">{{ item.label }}</label>
      </div>
    </div>
  </CromFieldShell>
</template>
