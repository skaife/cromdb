<script setup lang="ts">
// Yes or no: true and false, or the two values true-value and false-value
// give. Read mode says Yes or No. Unticked is the false value, so it is
// never empty once changed.

import { computed } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { plainText } from "./format.js";

const props = withDefaults(
  defineProps<
    FieldProps & {
      /** Stored when ticked. Default true. */
      trueValue?: unknown;
      /** Stored when not ticked. Default false. */
      falseValue?: unknown;
    }
  >(),
  { trueValue: () => true, falseValue: () => false },
);

const field = useCromField<unknown>(fieldOptions(props, "CromCheckbox"));
const checked = computed(() => sameValue(field.value.value, props.trueValue));
const format = (value: unknown) => {
  if (sameValue(value, props.trueValue)) return field.texts("field.yes");
  if (sameValue(value, props.falseValue)) return field.texts("field.no");
  return plainText(value);
};
const changed = (event: Event) => {
  field.value.value = (event.target as HTMLInputElement).checked ? props.trueValue : props.falseValue;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="checkbox" :format="format">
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
