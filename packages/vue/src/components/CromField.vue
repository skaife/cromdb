<script setup lang="ts">
// Any field by its type's name, for forms made from a list of field
// definitions: <CromField v-for="f in fields" :key="f.name" v-bind="f" />.
// type is a built-in name ("text", "date", "person"...) or one of the app's
// own, from createCromDB({ fields }). Every other prop is passed on to that
// field. An unknown type is an error at once, naming the known ones.

import type { Component } from "vue";
import { useCromDBContext } from "@cromdb/vue/internal";
import CromCheckbox from "./CromCheckbox.vue";
import CromCheckboxGroup from "./CromCheckboxGroup.vue";
import CromComboBox from "./CromComboBox.vue";
import CromDateField from "./CromDateField.vue";
import CromDateTimeField from "./CromDateTimeField.vue";
import CromMultiSelect from "./CromMultiSelect.vue";
import CromNumberField from "./CromNumberField.vue";
import CromPersonField from "./CromPersonField.vue";
import CromRadioGroup from "./CromRadioGroup.vue";
import CromSelect from "./CromSelect.vue";
import CromTagInput from "./CromTagInput.vue";
import CromTextArea from "./CromTextArea.vue";
import CromTextField from "./CromTextField.vue";
import CromTimeField from "./CromTimeField.vue";

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  /** The field's type: a built-in name, or one of the app's own (createCromDB({ fields })). */
  type: string;
}>();

/** The built-in fields by type name. */
const BUILT_IN: Readonly<Record<string, Component>> = {
  text: CromTextField,
  textarea: CromTextArea,
  number: CromNumberField,
  checkbox: CromCheckbox,
  select: CromSelect,
  radio: CromRadioGroup,
  combobox: CromComboBox,
  "checkbox-group": CromCheckboxGroup,
  "multi-select": CromMultiSelect,
  tags: CromTagInput,
  date: CromDateField,
  time: CromTimeField,
  datetime: CromDateTimeField,
  person: CromPersonField,
};

const own = useCromDBContext().settings.fields;
/** The app's own types come first: an app may give a built-in name a field of its own. */
const known = { ...BUILT_IN, ...own };
const chosen = Object.hasOwn(known, props.type) ? known[props.type] : undefined;
if (chosen === undefined) {
  throw new Error(`CromField has no type "${props.type}". The types are: ${Object.keys(known).sort().join(", ")}`);
}
</script>

<template>
  <component :is="chosen" v-bind="$attrs" />
</template>
