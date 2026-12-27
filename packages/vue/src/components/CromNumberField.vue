<script setup lang="ts">
// A number. decimals fixes the places shown; percent stores a fraction and
// shows it as a percent (0.25 is 25 %); currency ("EUR") shows an amount of
// it. Read mode writes it in the app's locale. Edit mode is the browser's
// number input, which takes the keyboard's arrows too. No number is null.

import { computed, ref, watch } from "vue";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps } from "./field.js";
import { formatNumber, numberOptions } from "./format.js";

const props = defineProps<
  FieldProps & {
    /** Places after the decimal point, shown and offered. */
    decimals?: number;
    /** Stores a fraction and shows a percent: 0.25 is 25 %. */
    percent?: boolean;
    /** Shows an amount of this currency (ISO 4217: "EUR", "USD"). */
    currency?: string;
    /** The smallest number offered (as shown: 0 to 100 for a percent). */
    min?: number;
    /** The largest number offered (as shown). */
    max?: number;
    placeholder?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromNumberField"));
describeField(field, { edits: (value) => typeof value === "number" && Number.isFinite(value) });
const style = computed(() => ({ decimals: props.decimals, percent: props.percent, currency: props.currency }));
const format = (value: unknown) => formatNumber(value, field.locale, style.value);
/** Shown percent is stored times 100. */
const scale = computed(() => (props.percent === true ? 100 : 1));
/** Places the input offers: decimals, else the currency's own, else any. */
const places = computed(() => {
  if (props.decimals !== undefined) return props.decimals;
  if (props.currency !== undefined) return new Intl.NumberFormat("en", numberOptions({ currency: props.currency })).resolvedOptions().maximumFractionDigits ?? 2;
  return null;
});
const step = computed(() => (places.value === null ? "any" : String(10 ** -places.value)));
/** What the input shows for a stored value: no rounding error from the percent's times 100. */
const shown = (value: unknown): string => (typeof value === "number" && Number.isFinite(value) ? String(Number((value * scale.value).toPrecision(15))) : "");
/** The stored value for what was typed: null for nothing, or for what isn't a number. */
const stored = (text: string): number | null => {
  if (text.trim() === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? Number((number / scale.value).toPrecision(15)) : null;
};
const unit = computed(() => {
  if (props.percent === true) return "%";
  return props.currency ?? null;
});

/** What is in the input, kept as typed ("2.50" stays "2.50") while it means the value. */
const text = ref(shown(field.value.value));
watch(
  () => field.value.value,
  (value) => {
    if (stored(text.value) !== (typeof value === "number" ? value : null)) text.value = shown(value);
  },
);
function put(typed: string): void {
  text.value = typed;
  field.value.value = stored(typed);
}
/** Typing changes the draft at once; a field that saves on change saves once the person is done with it (change). */
const typed = (event: Event) => {
  if (!field.savesOnChange.value) put((event.target as HTMLInputElement).value);
};
const committed = (event: Event) => {
  if (field.savesOnChange.value) put((event.target as HTMLInputElement).value);
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby }" :field="field" :label="label" :hint="hint" type="number" :format="format">
    <div class="crom-field__with-unit">
      <input
        :id="field.id"
        :value="text"
        class="crom-field__control"
        type="number"
        :step="step"
        :min="min"
        :max="max"
        :placeholder="placeholder"
        :aria-describedby="[unit === null ? null : `${field.id}-unit`, describedby].filter((id) => id != null).join(' ') || undefined"
        :aria-busy="field.saving.value || undefined"
        @input="typed"
        @change="committed"
      />
      <span v-if="unit !== null" :id="`${field.id}-unit`" class="crom-field__unit">{{ unit }}</span>
    </div>
  </CromFieldShell>
</template>
