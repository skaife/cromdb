<script setup lang="ts">
// Yes or no: true and false, or the two values true-value and false-value
// give. Read mode says Yes or No, or with read-as "box" shows a checkbox
// that can't be changed. Unticked is the false value, so it is never empty
// once changed.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { plainText } from "./format.js";

const props = withDefaults(
  defineProps<
    FieldProps & {
      /** Stored when ticked. Default true. */
      trueValue?: unknown;
      /** Stored when not ticked. Default false. */
      falseValue?: unknown;
      /**
       * What read mode shows: "text" (Yes or No) or "box" (a disabled
       * checkbox, ticked or not, with the label and hint). A stored value
       * that is neither true-value nor false-value is shown as text either
       * way. Default "text".
       */
      readAs?: "text" | "box";
    }
  >(),
  { trueValue: () => true, falseValue: () => false, readAs: "text" },
);

const field = useCromField<unknown>(fieldOptions(props, "CromCheckbox"));
const checked = computed(() => sameValue(field.value.value, props.trueValue));
const box = computed(
  () => field.mode.value === "read" && props.readAs === "box" && (checked.value || sameValue(field.value.value, props.falseValue)),
);
const format = (value: unknown) => {
  if (sameValue(value, props.trueValue)) return field.texts("field.yes");
  if (sameValue(value, props.falseValue)) return field.texts("field.no");
  return plainText(value);
};
// Read as a box it is drawn without CromFieldShell, which says the label and the format.
describeField(field, { label: () => props.label, format, edits: (value) => sameValue(value, props.trueValue) || sameValue(value, props.falseValue) });
const changed = (event: Event) => {
  field.value.value = (event.target as HTMLInputElement).checked ? props.trueValue : props.falseValue;
};
</script>

<template>
  <div v-if="box" class="crom-field crom-field--read crom-field--checkbox crom-field--box" :data-crom-field="field.name">
    <input
      :id="field.id"
      :checked="checked"
      class="crom-field__check crom-field__check--read"
      type="checkbox"
      disabled
      :aria-describedby="hint === undefined ? undefined : `${field.id}-hint`"
    />
    <label :id="`${field.id}-label`" class="crom-field__label" :for="field.id">{{ label }}</label>
    <p v-if="hint !== undefined" :id="`${field.id}-hint`" class="crom-field__hint">{{ hint }}</p>
  </div>
  <CromFieldShell v-else v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="checkbox" :format="format">
    <input
      :id="field.id"
      :checked="checked"
      class="crom-field__check"
      type="checkbox"
      :aria-describedby="describedby"
      :aria-busy="field.saving.value || undefined"
      @change="changed"
    />
  </CromFieldShell>
</template>
