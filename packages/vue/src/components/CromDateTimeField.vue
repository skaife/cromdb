<script setup lang="ts">
// A moment: a date and a time, stored as a CromDB datetime (a Date). Shown
// and edited in the viewer's time zone, or in timeZone ("Europe/Madrid"),
// which read mode then names. No moment is null.

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { formatDateTime, localDateTime, momentOf, zoneName } from "./format.js";

const props = defineProps<
  FieldProps & {
    /** The IANA time zone it is shown and edited in. Default: the viewer's. */
    timeZone?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromDateTimeField"));
describeField(field, { edits: (value) => value instanceof Date && !Number.isNaN(value.getTime()) });
const local = computed({
  get: () => {
    const value = field.value.value;
    return value instanceof Date && !Number.isNaN(value.getTime()) ? localDateTime(value, props.timeZone) : "";
  },
  set: (value: string) => {
    field.value.value = value === "" ? null : momentOf(value, props.timeZone);
  },
});
const format = (value: unknown) => formatDateTime(value, field.locale, props.timeZone);
const zone = computed(() => {
  if (props.timeZone === undefined) return null;
  const value = field.value.value;
  return zoneName(value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date(), field.locale, props.timeZone);
});
/** A field that saves on change saves once the moment is chosen (change), not on each part typed. */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) local.value = (event.target as HTMLInputElement).value;
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) local.value = (event.target as HTMLInputElement).value;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="datetime" :format="format">
    <div class="crom-field__with-unit">
      <input
        :id="field.id"
        :value="local"
        class="crom-field__control"
        type="datetime-local"
        :aria-describedby="[zone === null ? null : `${field.id}-unit`, describedby].filter((id) => id != null).join(' ') || undefined"
        :aria-busy="field.saving.value || undefined"
        @input="typed"
        @change="committed"
      />
      <span v-if="zone !== null" :id="`${field.id}-unit`" class="crom-field__unit">{{ zone }}</span>
    </div>
  </CromFieldShell>
</template>
