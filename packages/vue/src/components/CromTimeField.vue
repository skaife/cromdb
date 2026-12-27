<script setup lang="ts">
// A time of day with no date and no time zone, stored as "14:30": the same
// time wherever it is read. Read mode writes it in the app's locale. No time
// is null.

import { computed } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { formatTime, isTime } from "./format.js";

const props = defineProps<
  FieldProps & {
    /** The first time offered, as "08:00". */
    min?: string;
    /** The last time offered. */
    max?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromTimeField"));
describeField(field, { edits: isTime });
const time = computed({
  get: () => (typeof field.value.value === "string" ? field.value.value : ""),
  set: (value: string) => {
    field.value.value = value === "" ? null : value;
  },
});
const format = (value: unknown) => formatTime(value, field.locale);
/** A field that saves on change saves once the time is chosen (change), not on each part typed. */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) time.value = (event.target as HTMLInputElement).value;
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) time.value = (event.target as HTMLInputElement).value;
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="time" :format="format">
    <input
      :id="field.id"
      :value="time"
      class="crom-field__control"
      type="time"
      :min="min"
      :max="max"
      :aria-describedby="describedby"
      :aria-busy="field.saving.value || undefined"
      @input="typed"
      @change="committed"
    />
  </CromFieldShell>
</template>
