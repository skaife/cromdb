<script setup lang="ts">
// A text box with a list of options to choose from (the WAI-ARIA combobox
// with a listbox popup): typing filters the list, and a value typed that
// isn't in it is kept as typed. Options as for CromSelect; text typed that
// is an option's label (any case) is that option. Empty is null.

import { computed, watch } from "vue";
import { sameValue } from "@cromdb/vue/internal";
import CromFieldShell from "./CromFieldShell.vue";
import { describeField } from "./described.js";
import { fieldOptions, useCromField, type FieldProps, type SelectOption } from "./field.js";
import { plainText } from "./format.js";
import { useCombobox, type ListItem } from "./listbox.js";

const props = defineProps<
  FieldProps & {
    options: readonly SelectOption[];
    placeholder?: string;
  }
>();

const field = useCromField<unknown>(fieldOptions(props, "CromComboBox"));
const items = computed<ListItem[]>(() => props.options.map((option) => (typeof option === "string" ? { value: option, label: option } : option)));
const labelOf = (value: unknown) => items.value.find((item) => sameValue(item.value, value))?.label ?? plainText(value);
describeField(field, { edits: (value) => typeof value === "string" || items.value.some((item) => sameValue(item.value, value)) });
/** The value for text typed: an option whose label it is, or the text itself; nothing is null. */
const valueOf = (text: string): unknown => {
  if (text.trim() === "") return null;
  const wanted = text.trim().toLocaleLowerCase();
  const item = items.value.find((candidate) => candidate.label.toLocaleLowerCase() === wanted);
  return item === undefined ? text : item.value;
};
const shownText = (value: unknown) => (value === null || value === undefined ? "" : labelOf(value));

const optionId = (index: number) => `${field.id}-option-${index}`;
const box = useCombobox({
  optionId,
  items: () => items.value,
  selected: (item) => sameValue(item.value, field.value.value),
  choose: (item) => {
    box.text.value = item.label;
    field.value.value = item.value;
  },
});
box.text.value = shownText(field.value.value);
// The value changed elsewhere (loaded, restored, discarded): the text follows, unless the person is typing.
watch(
  () => field.value.value,
  (value) => {
    if (!box.expanded.value && !sameValue(valueOf(box.text.value), value)) box.text.value = shownText(value);
  },
);

/** Typing changes the draft at once; a field that saves on change saves once the person is done with it (change, or a choice). */
const typed = (event: Event) => {
  const text = (event.target as HTMLInputElement).value;
  box.typed(text);
  if (!field.savesOnChange.value) field.value.value = valueOf(text);
};
const committed = () => {
  if (field.savesOnChange.value && !sameValue(valueOf(box.text.value), field.value.value)) field.value.value = valueOf(box.text.value);
};
const left = () => {
  box.close();
  box.text.value = shownText(field.value.value);
};
</script>

<template>
  <CromFieldShell v-slot="{ describedby, labelId }" :field="field" :label="label" :hint="hint" type="combobox" :format="labelOf">
    <div class="crom-combobox">
      <input
        :id="field.id"
        :value="box.text.value"
        class="crom-field__control"
        type="text"
        role="combobox"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-expanded="box.expanded.value"
        :aria-controls="`${field.id}-list`"
        :aria-activedescendant="box.expanded.value && box.active.value >= 0 ? optionId(box.active.value) : undefined"
        :placeholder="placeholder"
        :aria-describedby="describedby"
        :aria-busy="field.saving.value || undefined"
        @input="typed"
        @change="committed"
        @keydown="box.keydown"
        @click="box.expanded.value ? box.close() : box.open()"
        @blur="left"
      />
      <ul v-show="box.expanded.value" :id="`${field.id}-list`" class="crom-listbox crom-listbox--popup" role="listbox" :aria-labelledby="labelId">
        <li
          v-for="(item, index) in box.shown.value"
          :id="optionId(index)"
          :key="index"
          :class="['crom-listbox__option', index === box.active.value ? 'crom-listbox__option--active' : null]"
          role="option"
          :aria-selected="sameValue(item.value, field.value.value)"
          @mousedown.prevent
          @click="box.pick(index)"
        >
          {{ item.label }}
        </li>
      </ul>
    </div>
  </CromFieldShell>
</template>
